package dev.wizzo.tapto;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MfaAuthenticationPlugin.class);
        registerPlugin(ShakeDetectorPlugin.class);
        registerPlugin(LocalMediaPlugin.class);
        registerPlugin(ZaparooNfcPlugin.class);
        super.onCreate(savedInstanceState);
        // The WebView vibrates on every long press, even one that turns into a
        // scroll. The app plays its own haptics when a press completes.
        getBridge().getWebView().setHapticFeedbackEnabled(false);
    }
}
