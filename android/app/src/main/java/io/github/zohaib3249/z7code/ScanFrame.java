package io.github.zohaib3249.z7code;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.util.AttributeSet;
import com.journeyapps.barcodescanner.ViewfinderView;

/** Where the QR code belongs: a clear square with marked corners, dark around it. */
public final class ScanFrame extends ViewfinderView {
    private final Paint dark = new Paint();
    private final Paint corner = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();
    private final RectF square = new RectF();
    private final float dp;

    public ScanFrame(Context context, AttributeSet attributes) {
        super(context, attributes);
        dp = getResources().getDisplayMetrics().density;
        dark.setColor(0x99000000);
        corner.setColor(0xFFFFFFFF);
        corner.setStyle(Paint.Style.STROKE);
        corner.setStrokeCap(Paint.Cap.ROUND);
        corner.setStrokeWidth(4 * dp);
    }

    @Override
    public void onDraw(Canvas canvas) {
        refreshSizes();
        if (framingRect != null) {
            square.set(framingRect);
        } else {
            // The camera is still starting: the square is there already.
            float side = Math.min(260 * dp, Math.min(getWidth(), getHeight()) * 0.8f);
            square.set(0, 0, side, side);
            square.offset((getWidth() - side) / 2, (getHeight() - side) / 2);
        }
        float round = 20 * dp;
        path.rewind();
        path.setFillType(Path.FillType.EVEN_ODD);
        path.addRect(0, 0, getWidth(), getHeight(), Path.Direction.CW);
        path.addRoundRect(square, round, round, Path.Direction.CW);
        canvas.drawPath(path, dark);
        // Each corner is the same piece, turned.
        float cx = square.centerX();
        float cy = square.centerY();
        float half = square.width() / 2;
        path.rewind();
        path.moveTo(cx - half, cy - half + round + 16 * dp);
        path.lineTo(cx - half, cy - half + round);
        path.arcTo(cx - half, cy - half, cx - half + 2 * round, cy - half + 2 * round, 180, 90, false);
        path.lineTo(cx - half + round + 16 * dp, cy - half);
        for (int i = 0; i < 4; i++) {
            canvas.save();
            canvas.rotate(90 * i, cx, cy);
            canvas.drawPath(path, corner);
            canvas.restore();
        }
    }
}
