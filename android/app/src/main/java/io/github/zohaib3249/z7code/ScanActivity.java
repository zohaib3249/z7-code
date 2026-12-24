package io.github.zohaib3249.z7code;

import com.journeyapps.barcodescanner.CaptureActivity;
import com.journeyapps.barcodescanner.DecoratedBarcodeView;

/** The camera for the QR code, in the look of the app. */
public final class ScanActivity extends CaptureActivity {
    @Override
    protected DecoratedBarcodeView initializeContent() {
        setContentView(R.layout.scan);
        findViewById(R.id.close).setOnClickListener((v) -> finish());
        return findViewById(R.id.scanner);
    }
}
