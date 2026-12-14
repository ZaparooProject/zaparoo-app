import Capacitor
import CoreNFC
import Foundation

/**
 * NFC tag reading and writing for the app. See src/lib/nativeNfc.ts for the
 * JS contract.
 *
 * A scan session is one NFCTagReaderSession polling ISO 14443 and ISO 15693.
 * Each tag found is connected, its NDEF message read, and reported with
 * `nfcTagScanned`; it stays connected for write, erase, read-only and
 * transceive until the session ends. After a write the session polls again,
 * so a tag still held is reported again and JS can read back what it wrote.
 *
 * All session state is touched on `queue`, which is also the session's
 * delegate queue.
 */
@objc(ZaparooNfcPlugin)
public class ZaparooNfcPlugin: CAPPlugin, CAPBridgedPlugin, NFCTagReaderSessionDelegate {
    public let identifier = "ZaparooNfcPlugin"
    public let jsName = "ZaparooNfc"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isSupported", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isEnabled", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAntennaInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startScanSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopScanSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAlertMessage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "format", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "erase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "makeReadOnly", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "transceive", returnType: CAPPluginReturnPromise)
    ]

    /// How long after a write the session polls again, so JS is waiting for
    /// the next tag before the held tag is reported again.
    private static let repollDelay: TimeInterval = 0.5

    private let queue = DispatchQueue(label: "dev.wizzo.tapto.nfc")
    private var session: NFCTagReaderSession?
    private var currentTag: NFCTag?

    // MARK: Availability

    @objc func isAvailable(_ call: CAPPluginCall) {
        call.resolve(["nfc": NFCTagReaderSession.readingAvailable, "hce": false])
    }

    @objc func isSupported(_ call: CAPPluginCall) {
        call.resolve(["nfc": NFCTagReaderSession.readingAvailable, "hce": false])
    }

    @objc func isEnabled(_ call: CAPPluginCall) {
        // iOS has no NFC switch: reading works wherever it is available.
        call.resolve(["isEnabled": NFCTagReaderSession.readingAvailable])
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        call.unavailable("iOS has no NFC settings.")
    }

    @objc func getAntennaInfo(_ call: CAPPluginCall) {
        call.unavailable("iOS does not report the NFC antenna position.")
    }

    // MARK: Sessions

    @objc func startScanSession(_ call: CAPPluginCall) {
        guard NFCTagReaderSession.readingAvailable else {
            call.reject("NFC is not available on this device.")
            return
        }
        let alertMessage = call.getString("alertMessage")
        queue.async {
            self.session?.invalidate()
            self.currentTag = nil
            guard let session = NFCTagReaderSession(
                pollingOption: [.iso14443, .iso15693],
                delegate: self,
                queue: self.queue
            ) else {
                call.reject("Could not start an NFC session.")
                return
            }
            if let alertMessage, !alertMessage.isEmpty {
                session.alertMessage = alertMessage
            }
            self.session = session
            session.begin()
            call.resolve()
        }
    }

    @objc func stopScanSession(_ call: CAPPluginCall) {
        let errorMessage = call.getString("errorMessage")
        queue.async {
            if let session = self.session {
                if let errorMessage, !errorMessage.isEmpty {
                    session.invalidate(errorMessage: errorMessage)
                } else {
                    session.invalidate()
                }
            }
            call.resolve()
        }
    }

    @objc func setAlertMessage(_ call: CAPPluginCall) {
        guard let message = call.getString("message") else {
            call.reject("message is required.")
            return
        }
        queue.async {
            self.session?.alertMessage = message
            call.resolve()
        }
    }

    public func tagReaderSessionDidBecomeActive(_ session: NFCTagReaderSession) {}

    public func tagReaderSession(_ session: NFCTagReaderSession, didInvalidateWithError error: Error) {
        guard session === self.session else { return }
        self.session = nil
        currentTag = nil
        let code = (error as? NFCReaderError)?.code
        switch code {
        case .readerSessionInvalidationErrorUserCanceled,
             .readerSessionInvalidationErrorSessionTimeout,
             .readerSessionInvalidationErrorFirstNDEFTagRead:
            // Cancelled by the user, ended by the app, or timed out without
            // a tag: none of these is a failure.
            notifyListeners("scanSessionCanceled", data: [:])
        default:
            notifyListeners("scanSessionError", data: ["message": error.localizedDescription])
        }
    }

    public func tagReaderSession(_ session: NFCTagReaderSession, didDetect tags: [NFCTag]) {
        guard session === self.session, let tag = tags.first else { return }
        session.connect(to: tag) { error in
            guard session === self.session else { return }
            if let error {
                CAPLog.print("ZaparooNfc: connect failed: \(error.localizedDescription)")
                self.repoll(session)
                return
            }
            self.currentTag = tag
            self.describe(tag) { description in
                guard session === self.session else { return }
                self.notifyListeners("nfcTagScanned", data: ["nfcTag": description])
            }
        }
    }

    private func repoll(_ session: NFCTagReaderSession, after delay: TimeInterval = 0) {
        queue.asyncAfter(deadline: .now() + delay) {
            guard session === self.session else { return }
            session.restartPolling()
        }
    }

    // MARK: Describing tags

    /// The tag as JS sees it, with its NDEF message read.
    private func describe(_ tag: NFCTag, completion: @escaping ([String: Any]) -> Void) {
        var result: [String: Any] = [:]
        switch tag {
        case let .miFare(mifare):
            result["id"] = bytes(mifare.identifier)
            var techTypes = ["NFC_A"]
            switch mifare.mifareFamily {
            case .ultralight:
                techTypes.append("MIFARE_ULTRALIGHT")
            case .plus:
                techTypes.append("MIFARE_PLUS")
            case .desfire:
                techTypes.append(contentsOf: ["ISO_DEP", "MIFARE_DESFIRE"])
            default:
                break
            }
            result["techTypes"] = techTypes
            if let historicalBytes = mifare.historicalBytes {
                result["historicalBytes"] = bytes(historicalBytes)
            }
        case let .iso7816(iso):
            result["id"] = bytes(iso.identifier)
            result["techTypes"] = ["NFC_A", "ISO_DEP", "ISO_7816"]
            if let historicalBytes = iso.historicalBytes {
                result["historicalBytes"] = bytes(historicalBytes)
            }
            if let applicationData = iso.applicationData {
                result["applicationData"] = bytes(applicationData)
            }
        case let .iso15693(iso):
            result["id"] = bytes(iso.identifier)
            result["techTypes"] = ["NFC_V"]
            result["manufacturerCode"] = iso.icManufacturerCode
        case let .feliCa(felica):
            result["id"] = bytes(felica.currentIDm)
            result["techTypes"] = ["NFC_F"]
            result["systemCode"] = bytes(felica.currentSystemCode)
        @unknown default:
            completion(result)
            return
        }

        guard let ndefTag = ndefTag(tag) else {
            completion(result)
            return
        }
        ndefTag.queryNDEFStatus { status, capacity, error in
            if error != nil || status == .notSupported {
                completion(result)
                return
            }
            var techTypes = result["techTypes"] as? [String] ?? []
            techTypes.append("NDEF")
            result["techTypes"] = techTypes
            result["maxSize"] = capacity
            result["isWritable"] = status == .readWrite
            result["canMakeReadOnly"] = status == .readWrite
            ndefTag.readNDEF { message, _ in
                // An empty tag reads as an error with no message.
                if let message {
                    result["message"] = self.describe(message)
                }
                completion(result)
            }
        }
    }

    private func describe(_ message: NFCNDEFMessage) -> [String: Any] {
        let records: [[String: Any]] = message.records.map { record in
            [
                "tnf": Int(record.typeNameFormat.rawValue),
                "type": bytes(record.type),
                "id": bytes(record.identifier),
                "payload": bytes(record.payload)
            ]
        }
        return ["records": records]
    }

    // MARK: Writing

    @objc func write(_ call: CAPPluginCall) {
        guard let records = call.getObject("message")?["records"] as? [Any] else {
            call.reject("message is required.")
            return
        }
        let message: NFCNDEFMessage
        do {
            message = try ndefMessage(records)
        } catch {
            call.reject("Invalid NDEF message: \(error.localizedDescription)")
            return
        }
        withNdefTag(call) { session, ndefTag in
            self.writeNdef(message, to: ndefTag, call) {
                call.resolve()
                // Report the held tag again so JS can read back the write.
                self.repoll(session, after: Self.repollDelay)
            }
        }
    }

    @objc func format(_ call: CAPPluginCall) {
        call.unavailable("iOS cannot format NFC tags.")
    }

    @objc func erase(_ call: CAPPluginCall) {
        let empty = NFCNDEFPayload(format: .empty, type: Data(), identifier: Data(), payload: Data())
        let message = NFCNDEFMessage(records: [empty])
        withNdefTag(call) { _, ndefTag in
            self.writeNdef(message, to: ndefTag, call) {
                call.resolve()
            }
        }
    }

    @objc func makeReadOnly(_ call: CAPPluginCall) {
        withNdefTag(call) { _, ndefTag in
            ndefTag.writeLock { error in
                if let error {
                    call.reject(error.localizedDescription)
                    return
                }
                call.resolve()
            }
        }
    }

    private func writeNdef(
        _ message: NFCNDEFMessage,
        to ndefTag: NFCNDEFTag,
        _ call: CAPPluginCall,
        onWritten: @escaping () -> Void
    ) {
        ndefTag.queryNDEFStatus { status, capacity, error in
            if let error {
                call.reject(error.localizedDescription)
                return
            }
            switch status {
            case .notSupported:
                call.reject("Tag is not NDEF formatted.")
                return
            case .readOnly:
                call.reject("Tag is read-only.")
                return
            default:
                break
            }
            if message.length > capacity {
                call.reject("Message is too large for the tag (\(message.length) of \(capacity) bytes).")
                return
            }
            ndefTag.writeNDEF(message) { error in
                if let error {
                    call.reject(error.localizedDescription)
                    return
                }
                onWritten()
            }
        }
    }

    // MARK: Raw commands

    @objc func connect(_ call: CAPPluginCall) {
        // The session connects each tag as it is found.
        call.resolve()
    }

    @objc func close(_ call: CAPPluginCall) {
        call.resolve()
    }

    @objc func transceive(_ call: CAPPluginCall) {
        guard let data = call.getArray("data", Int.self) else {
            call.reject("data is required.")
            return
        }
        let command = Data(data.map { UInt8(truncatingIfNeeded: $0) })
        queue.async {
            guard self.session != nil, let tag = self.currentTag else {
                call.reject("No NFC tag was detected.")
                return
            }
            switch tag {
            case let .miFare(mifare):
                mifare.sendMiFareCommand(commandPacket: command) { response, error in
                    if let error {
                        call.reject(error.localizedDescription)
                        return
                    }
                    call.resolve(["response": self.bytes(response)])
                }
            case let .iso7816(iso):
                guard let apdu = NFCISO7816APDU(data: command) else {
                    call.reject("Invalid APDU.")
                    return
                }
                iso.sendCommand(apdu: apdu) { response, sw1, sw2, error in
                    if let error {
                        call.reject(error.localizedDescription)
                        return
                    }
                    call.resolve(["response": self.bytes(response) + [Int(sw1), Int(sw2)]])
                }
            default:
                call.reject("Transceive is not supported for this tag.")
            }
        }
    }

    // MARK: Helpers

    /// Runs `body` on the queue with the current tag as an NDEF tag.
    private func withNdefTag(
        _ call: CAPPluginCall,
        _ body: @escaping (NFCTagReaderSession, NFCNDEFTag) -> Void
    ) {
        queue.async {
            guard let session = self.session, let tag = self.currentTag else {
                call.reject("No NFC tag was detected.")
                return
            }
            guard let ndefTag = self.ndefTag(tag) else {
                call.reject("Tag is not NDEF formatted.")
                return
            }
            body(session, ndefTag)
        }
    }

    private func ndefTag(_ tag: NFCTag) -> NFCNDEFTag? {
        switch tag {
        case let .miFare(mifare):
            return mifare
        case let .iso7816(iso):
            return iso
        case let .iso15693(iso):
            return iso
        case let .feliCa(felica):
            return felica
        @unknown default:
            return nil
        }
    }

    private enum NdefError: LocalizedError {
        case invalidRecord

        var errorDescription: String? { "invalid record" }
    }

    private func ndefMessage(_ records: [Any]) throws -> NFCNDEFMessage {
        let payloads: [NFCNDEFPayload] = try records.map { item in
            guard
                let record = item as? [String: Any],
                let tnf = record["tnf"] as? Int,
                let format = NFCTypeNameFormat(rawValue: UInt8(truncatingIfNeeded: tnf))
            else {
                throw NdefError.invalidRecord
            }
            return NFCNDEFPayload(
                format: format,
                type: data(record["type"]),
                identifier: data(record["id"]),
                payload: data(record["payload"])
            )
        }
        if payloads.isEmpty {
            return NFCNDEFMessage(records: [
                NFCNDEFPayload(format: .empty, type: Data(), identifier: Data(), payload: Data())
            ])
        }
        return NFCNDEFMessage(records: payloads)
    }

    private func data(_ value: Any?) -> Data {
        guard let values = value as? [Any] else { return Data() }
        return Data(values.compactMap { ($0 as? NSNumber)?.uint8Value })
    }

    private func bytes(_ data: Data) -> [Int] {
        data.map { Int($0) }
    }
}
