package com.polyglot.intel;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeAudioBridgePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
