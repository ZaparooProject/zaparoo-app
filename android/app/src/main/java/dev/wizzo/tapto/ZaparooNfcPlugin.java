package dev.wizzo.tapto;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.nfc.FormatException;
import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.TagLostException;
import android.nfc.tech.IsoDep;
import android.nfc.tech.MifareClassic;
import android.nfc.tech.MifareUltralight;
import android.nfc.tech.Ndef;
import android.nfc.tech.NdefFormatable;
import android.nfc.tech.NfcA;
import android.nfc.tech.NfcB;
import android.nfc.tech.NfcBarcode;
import android.nfc.tech.NfcF;
import android.nfc.tech.NfcV;
import android.nfc.tech.TagTechnology;
import android.os.Build;
import android.os.Parcelable;
import android.provider.Settings;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * NFC tag reading and writing for the app. See src/lib/nativeNfc.ts for the
 * JS contract.
 *
 * The adapter stays in reader mode whenever the activity is resumed, and tags
 * are reported only while JS has a scan session open. Switching reader mode
 * off as a session ends would let Android find the tag of that same tap again
 * and dispatch it through the manifest's intent filters, which starts another
 * copy of the app; with it on, a tag tapped while the app is open outside a
 * session is simply ignored. Tags that reach the app through those intent
 * filters while it is in the background or closed (including the one that
 * launched it) are reported the same way, so the passive listener can act on
 * them. The last
 * tag seen stays current for write, format, erase, read-only and transceive
 * until the next tag replaces it.
 *
 * Tag I/O blocks, so it runs on one background thread, in call order.
 */
@CapacitorPlugin(name = "ZaparooNfc")
public class ZaparooNfcPlugin extends Plugin {

    private static final String TAG = "ZaparooNfc";

    private static final int READER_FLAGS =
        NfcAdapter.FLAG_READER_NFC_A |
        NfcAdapter.FLAG_READER_NFC_B |
        NfcAdapter.FLAG_READER_NFC_F |
        NfcAdapter.FLAG_READER_NFC_V |
        NfcAdapter.FLAG_READER_NFC_BARCODE;

    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private NfcAdapter adapter;
    // Whether JS has a scan session open. Written on the main thread, read
    // by the reader callback.
    private volatile boolean sessionActive = false;
    private boolean paused = false;
    private volatile Tag currentTag;
    // Bumped when a scan session starts or stops, so tag work queued for one
    // session never runs after it ends.
    private volatile int sessionGeneration = 0;
    // The technology connect() opened. Only touched on the io thread.
    private TagTechnology connectedTech;

    @Override
    public void load() {
        adapter = NfcAdapter.getDefaultAdapter(getContext());
        Activity activity = getActivity();
        if (activity != null) {
            handleNfcIntent(activity.getIntent(), true);
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        handleNfcIntent(intent, false);
    }

    @Override
    protected void handleOnPause() {
        paused = true;
        // Reader mode only works while the activity is resumed.
        disableReaderMode();
    }

    @Override
    protected void handleOnResume() {
        paused = false;
        enableReaderMode();
    }

    @Override
    protected void handleOnDestroy() {
        sessionActive = false;
        disableReaderMode();
        io.shutdownNow();
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        call.resolve(availability());
    }

    @PluginMethod
    public void isSupported(PluginCall call) {
        call.resolve(availability());
    }

    @PluginMethod
    public void isEnabled(PluginCall call) {
        JSObject result = new JSObject();
        result.put("isEnabled", adapter != null && adapter.isEnabled());
        call.resolve(result);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity to open settings from.");
            return;
        }
        try {
            activity.startActivity(new Intent(Settings.ACTION_NFC_SETTINGS));
        } catch (ActivityNotFoundException e) {
            activity.startActivity(new Intent(Settings.ACTION_WIRELESS_SETTINGS));
        }
        call.resolve();
    }

    @PluginMethod
    public void getAntennaInfo(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            call.unavailable("NFC antenna info needs Android 14.");
            return;
        }
        if (adapter == null) {
            call.unavailable("NFC is not available.");
            return;
        }
        android.nfc.NfcAntennaInfo info = adapter.getNfcAntennaInfo();
        if (info == null) {
            call.unavailable("NFC antenna info is not available.");
            return;
        }
        JSArray antennas = new JSArray();
        for (android.nfc.AvailableNfcAntenna antenna : info.getAvailableNfcAntennas()) {
            JSObject point = new JSObject();
            point.put("locationX", antenna.getLocationX());
            point.put("locationY", antenna.getLocationY());
            antennas.put(point);
        }
        JSObject result = new JSObject();
        result.put("availableAntennas", antennas);
        result.put("deviceWidth", info.getDeviceWidth());
        result.put("deviceHeight", info.getDeviceHeight());
        result.put("isDeviceFoldable", info.isDeviceFoldable());
        call.resolve(result);
    }

    @PluginMethod
    public void startScanSession(PluginCall call) {
        if (adapter == null) {
            call.reject("NFC is not available on this device.");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("NFC is not enabled.");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            sessionActive = true;
            sessionGeneration++;
            if (!paused) {
                // Normally on already; NFC may have been switched on since.
                enableReaderMode();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void stopScanSession(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            // Reader mode stays on: see the class comment.
            sessionActive = false;
            sessionGeneration++;
            io.execute(this::closeConnectedTech);
            call.resolve();
        });
    }

    @PluginMethod
    public void setAlertMessage(PluginCall call) {
        // iOS only: Android shows no scan sheet.
        call.resolve();
    }

    @PluginMethod
    public void write(PluginCall call) {
        JSObject message = call.getObject("message");
        if (message == null) {
            call.reject("message is required.");
            return;
        }
        NdefMessage ndefMessage;
        try {
            ndefMessage = toNdefMessage(message);
        } catch (JSONException | IllegalArgumentException e) {
            call.reject("Invalid NDEF message: " + e.getMessage());
            return;
        }
        runOnTag(call, (tag) -> {
            writeNdef(tag, ndefMessage);
            call.resolve();
        });
    }

    @PluginMethod
    public void format(PluginCall call) {
        runOnTag(call, (tag) -> {
            NdefFormatable formatable = NdefFormatable.get(tag);
            if (formatable == null) {
                call.reject("Tag cannot be formatted as NDEF.");
                return;
            }
            try {
                // A failed connect means format never ran, so it rejects.
                formatable.connect();
                try {
                    formatable.format(emptyMessage());
                } catch (TagLostException e) {
                    throw e;
                } catch (IOException e) {
                    // MIFARE Classic cards can format fine and then fail the
                    // NDEF check Android runs on the same activation. The write
                    // flow reads the tag again on the next tap, which confirms it.
                    Logger.warn(TAG, "Format reported an I/O error; the next scan confirms it: " + e);
                }
            } finally {
                closeQuietly(formatable);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void erase(PluginCall call) {
        runOnTag(call, (tag) -> {
            if (Ndef.get(tag) == null) {
                NdefFormatable formatable = NdefFormatable.get(tag);
                if (formatable == null) {
                    call.reject("Tag is not NDEF formatted.");
                    return;
                }
                try {
                    formatable.connect();
                    formatable.format(emptyMessage());
                } finally {
                    closeQuietly(formatable);
                }
            } else {
                writeNdef(tag, emptyMessage());
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void makeReadOnly(PluginCall call) {
        runOnTag(call, (tag) -> {
            Ndef ndef = Ndef.get(tag);
            if (ndef == null) {
                call.reject("Tag is not NDEF formatted.");
                return;
            }
            boolean locked;
            try {
                ndef.connect();
                locked = ndef.makeReadOnly();
            } finally {
                closeQuietly(ndef);
            }
            if (!locked) {
                call.reject("Tag cannot be made read-only.");
                return;
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String techType = call.getString("techType");
        runOnTag(call, (tag) -> {
            TagTechnology tech = techFor(tag, techType);
            if (tech == null) {
                call.reject("Tag does not support " + techType + ".");
                return;
            }
            closeConnectedTech();
            tech.connect();
            connectedTech = tech;
            call.resolve();
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        io.execute(() -> {
            closeConnectedTech();
            call.resolve();
        });
    }

    @PluginMethod
    public void transceive(PluginCall call) {
        JSArray data = call.getArray("data");
        if (data == null) {
            call.reject("data is required.");
            return;
        }
        byte[] command;
        try {
            command = toBytes(data);
        } catch (JSONException e) {
            call.reject("Invalid data: " + e.getMessage());
            return;
        }
        runOnTag(call, (tag) -> {
            TagTechnology tech = connectedTech;
            if (tech == null || !tech.isConnected()) {
                call.reject("Tag is not connected.");
                return;
            }
            byte[] response = transceive(tech, command);
            JSObject result = new JSObject();
            result.put("response", toJSArray(response));
            call.resolve(result);
        });
    }

    // Reading tags

    private void enableReaderMode() {
        Activity activity = getActivity();
        if (adapter == null || activity == null) {
            return;
        }
        try {
            adapter.enableReaderMode(activity, this::onTagDiscovered, READER_FLAGS, null);
        } catch (IllegalStateException e) {
            Logger.warn(TAG, "Reader mode not enabled: " + e.getMessage());
        }
    }

    private void disableReaderMode() {
        Activity activity = getActivity();
        if (adapter == null || activity == null) {
            return;
        }
        try {
            adapter.disableReaderMode(activity);
        } catch (IllegalStateException e) {
            Logger.debug(TAG, "Reader mode not disabled: " + e.getMessage());
        }
    }

    private void onTagDiscovered(Tag tag) {
        if (!sessionActive) {
            return;
        }
        currentTag = tag;
        io.execute(this::closeConnectedTech);
        notifyTagScanned(tag, false);
    }

    /**
     * @param launchedApp the intent started this activity, so the tap
     *     happened outside the app. Kept until a listener is added: the
     *     intent arrives before JS has registered one.
     */
    private void handleNfcIntent(Intent intent, boolean launchedApp) {
        if (intent == null) {
            return;
        }
        String action = intent.getAction();
        if (
            !NfcAdapter.ACTION_NDEF_DISCOVERED.equals(action) &&
            !NfcAdapter.ACTION_TECH_DISCOVERED.equals(action) &&
            !NfcAdapter.ACTION_TAG_DISCOVERED.equals(action)
        ) {
            return;
        }
        Tag tag = tagFromIntent(intent);
        // Handled once: a recreated activity gets the same intent again.
        intent.setAction(null);
        if (tag == null) {
            return;
        }
        currentTag = tag;
        notifyTagScanned(tag, launchedApp);
    }

    @SuppressWarnings("deprecation")
    private Tag tagFromIntent(Intent intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(NfcAdapter.EXTRA_TAG, Tag.class);
        }
        Parcelable tag = intent.getParcelableExtra(NfcAdapter.EXTRA_TAG);
        return tag instanceof Tag ? (Tag) tag : null;
    }

    private void notifyTagScanned(Tag tag, boolean launchedApp) {
        JSObject event = new JSObject();
        try {
            event.put("nfcTag", describeTag(tag));
            if (launchedApp) {
                event.put("launchedApp", true);
            }
        } catch (JSONException e) {
            Logger.error(TAG, "Could not describe tag", e);
            return;
        }
        notifyListeners("nfcTagScanned", event, launchedApp);
    }

    /** The tag as JS sees it. Uses only what discovery cached; no tag I/O. */
    private JSObject describeTag(Tag tag) throws JSONException {
        JSObject result = new JSObject();
        result.put("id", toJSArray(tag.getId()));

        JSArray techTypes = new JSArray();
        for (String tech : tag.getTechList()) {
            String name = techTypeName(tech);
            if (name != null) {
                techTypes.put(name);
            }
        }
        result.put("techTypes", techTypes);

        Ndef ndef = Ndef.get(tag);
        if (ndef != null) {
            result.put("maxSize", ndef.getMaxSize());
            result.put("isWritable", ndef.isWritable());
            result.put("canMakeReadOnly", ndef.canMakeReadOnly());
            NdefMessage message = ndef.getCachedNdefMessage();
            if (message != null) {
                result.put("message", fromNdefMessage(message));
            }
        }

        NfcA nfcA = NfcA.get(tag);
        if (nfcA != null) {
            result.put("atqa", toJSArray(nfcA.getAtqa()));
            result.put("sak", toJSArray(new byte[] { (byte) nfcA.getSak() }));
        }
        IsoDep isoDep = IsoDep.get(tag);
        if (isoDep != null) {
            if (isoDep.getHistoricalBytes() != null) {
                result.put("historicalBytes", toJSArray(isoDep.getHistoricalBytes()));
            }
            if (isoDep.getHiLayerResponse() != null) {
                result.put("hiLayerResponse", toJSArray(isoDep.getHiLayerResponse()));
            }
        }
        NfcB nfcB = NfcB.get(tag);
        if (nfcB != null) {
            result.put("applicationData", toJSArray(nfcB.getApplicationData()));
            result.put("protocolInfo", toJSArray(nfcB.getProtocolInfo()));
        }
        NfcF nfcF = NfcF.get(tag);
        if (nfcF != null) {
            result.put("manufacturer", toJSArray(nfcF.getManufacturer()));
            result.put("systemCode", toJSArray(nfcF.getSystemCode()));
        }
        NfcV nfcV = NfcV.get(tag);
        if (nfcV != null) {
            result.put("dsfId", toJSArray(new byte[] { nfcV.getDsfId() }));
            result.put("responseFlags", toJSArray(new byte[] { nfcV.getResponseFlags() }));
            // ISO 15693 UIDs arrive least significant byte first; the IC
            // manufacturer code is the byte after the fixed E0.
            byte[] id = tag.getId();
            if (id != null && id.length == 8) {
                result.put("manufacturerCode", id[6] & 0xff);
            }
        }
        return result;
    }

    private static String techTypeName(String techClass) {
        if (NfcA.class.getName().equals(techClass)) return "NFC_A";
        if (NfcB.class.getName().equals(techClass)) return "NFC_B";
        if (NfcF.class.getName().equals(techClass)) return "NFC_F";
        if (NfcV.class.getName().equals(techClass)) return "NFC_V";
        if (IsoDep.class.getName().equals(techClass)) return "ISO_DEP";
        if (Ndef.class.getName().equals(techClass)) return "NDEF";
        if (NdefFormatable.class.getName().equals(techClass)) return "NDEF_FORMATABLE";
        if (MifareClassic.class.getName().equals(techClass)) return "MIFARE_CLASSIC";
        if (MifareUltralight.class.getName().equals(techClass)) return "MIFARE_ULTRALIGHT";
        if (NfcBarcode.class.getName().equals(techClass)) return "NFC_BARCODE";
        return null;
    }

    // Tag I/O

    private interface TagOperation {
        void run(Tag tag) throws IOException, FormatException;
    }

    /**
     * Runs a tag operation on the io thread and rejects with its failure. The
     * operation acts on the tag present when it was called, and only while the
     * scan session it was called in is still open.
     */
    private void runOnTag(PluginCall call, TagOperation operation) {
        Tag tag = currentTag;
        int generation = sessionGeneration;
        io.execute(() -> {
            if (tag == null) {
                call.reject("No NFC tag was detected.");
                return;
            }
            if (generation != sessionGeneration) {
                call.reject("The scan session ended.");
                return;
            }
            try {
                operation.run(tag);
            } catch (IOException e) {
                // TagLostException and most transport failures.
                call.reject(messageOr(e, "Tag was lost."), e);
            } catch (FormatException e) {
                call.reject(messageOr(e, "Malformed NDEF message."), e);
            } catch (SecurityException e) {
                // A tag handle from an earlier discovery: "Tag ... is out of date".
                call.reject(messageOr(e, "Tag is out of date."), e);
            } catch (IllegalStateException e) {
                call.reject(messageOr(e, "Only one TagTechnology can be connected at a time."), e);
            } catch (RuntimeException e) {
                call.reject(messageOr(e, "NFC operation failed."), e);
            }
        });
    }

    private void writeNdef(Tag tag, NdefMessage message) throws IOException, FormatException {
        Ndef ndef = Ndef.get(tag);
        if (ndef == null) {
            throw new IOException(
                NdefFormatable.get(tag) != null
                    ? "Tag is not NDEF formatted."
                    : "Tag does not support NDEF."
            );
        }
        closeConnectedTech();
        try {
            ndef.connect();
            if (!ndef.isWritable()) {
                throw new IOException("Tag is read-only.");
            }
            int size = message.getByteArrayLength();
            if (size > ndef.getMaxSize()) {
                throw new IOException(
                    "Message is too large for the tag (" + size + " of " + ndef.getMaxSize() + " bytes)."
                );
            }
            ndef.writeNdefMessage(message);
        } finally {
            closeQuietly(ndef);
        }
    }

    private static TagTechnology techFor(Tag tag, String techType) {
        if (techType == null) return null;
        switch (techType) {
            case "NFC_A":
                return NfcA.get(tag);
            case "NFC_B":
                return NfcB.get(tag);
            case "NFC_F":
                return NfcF.get(tag);
            case "NFC_V":
                return NfcV.get(tag);
            case "ISO_DEP":
                return IsoDep.get(tag);
            case "NDEF":
                return Ndef.get(tag);
            case "NDEF_FORMATABLE":
                return NdefFormatable.get(tag);
            case "MIFARE_CLASSIC":
                return MifareClassic.get(tag);
            case "MIFARE_ULTRALIGHT":
                return MifareUltralight.get(tag);
            case "NFC_BARCODE":
                return NfcBarcode.get(tag);
            default:
                return null;
        }
    }

    private static byte[] transceive(TagTechnology tech, byte[] command) throws IOException {
        if (tech instanceof NfcA) return ((NfcA) tech).transceive(command);
        if (tech instanceof NfcB) return ((NfcB) tech).transceive(command);
        if (tech instanceof NfcF) return ((NfcF) tech).transceive(command);
        if (tech instanceof NfcV) return ((NfcV) tech).transceive(command);
        if (tech instanceof IsoDep) return ((IsoDep) tech).transceive(command);
        if (tech instanceof MifareUltralight) return ((MifareUltralight) tech).transceive(command);
        if (tech instanceof MifareClassic) return ((MifareClassic) tech).transceive(command);
        throw new IOException("Transceive is not supported for this technology.");
    }

    private void closeConnectedTech() {
        TagTechnology tech = connectedTech;
        connectedTech = null;
        closeQuietly(tech);
    }

    private static void closeQuietly(TagTechnology tech) {
        if (tech == null) return;
        try {
            tech.close();
        } catch (IOException | RuntimeException e) {
            // Already closed, or the tag has gone.
        }
    }

    // Conversions

    private JSObject availability() {
        JSObject result = new JSObject();
        result.put("nfc", adapter != null);
        result.put(
            "hce",
            getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION)
        );
        return result;
    }

    private static NdefMessage emptyMessage() {
        return new NdefMessage(new NdefRecord(NdefRecord.TNF_EMPTY, null, null, null));
    }

    private static NdefMessage toNdefMessage(JSONObject message) throws JSONException {
        JSONArray records = message.getJSONArray("records");
        if (records.length() == 0) {
            return emptyMessage();
        }
        NdefRecord[] ndefRecords = new NdefRecord[records.length()];
        for (int i = 0; i < records.length(); i++) {
            JSONObject record = records.getJSONObject(i);
            ndefRecords[i] = new NdefRecord(
                (short) record.getInt("tnf"),
                toBytes(record.optJSONArray("type")),
                toBytes(record.optJSONArray("id")),
                toBytes(record.optJSONArray("payload"))
            );
        }
        return new NdefMessage(ndefRecords);
    }

    private static JSObject fromNdefMessage(NdefMessage message) {
        JSArray records = new JSArray();
        for (NdefRecord record : message.getRecords()) {
            JSObject item = new JSObject();
            item.put("tnf", record.getTnf());
            item.put("type", toJSArray(record.getType()));
            item.put("id", toJSArray(record.getId()));
            item.put("payload", toJSArray(record.getPayload()));
            records.put(item);
        }
        JSObject result = new JSObject();
        result.put("records", records);
        return result;
    }

    private static JSArray toJSArray(byte[] bytes) {
        JSArray array = new JSArray();
        if (bytes != null) {
            for (byte b : bytes) {
                array.put(b & 0xff);
            }
        }
        return array;
    }

    private static byte[] toBytes(JSONArray array) throws JSONException {
        if (array == null) {
            return new byte[0];
        }
        byte[] bytes = new byte[array.length()];
        for (int i = 0; i < array.length(); i++) {
            bytes[i] = (byte) array.getInt(i);
        }
        return bytes;
    }

    private static String messageOr(Exception e, String fallback) {
        String message = e.getMessage();
        return message == null || message.isEmpty() ? fallback : message;
    }
}
