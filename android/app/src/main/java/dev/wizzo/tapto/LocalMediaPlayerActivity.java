package dev.wizzo.tapto;

import android.content.ComponentName;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;
import androidx.media3.ui.PlayerView;
import com.google.common.util.concurrent.ListenableFuture;
import java.util.concurrent.ExecutionException;

/**
 * Full-screen video for local playback. It shows the shared session player
 * through its own MediaController, so LocalMediaPlugin keeps receiving state
 * events. Closing it stops the video; leaving the app pauses it.
 */
public class LocalMediaPlayerActivity extends AppCompatActivity {

    static final String EXTRA_URI = "uri";

    private PlayerView playerView;
    private String videoUri;
    private ListenableFuture<MediaController> controllerFuture;
    private MediaController controller;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        videoUri = getIntent().getStringExtra(EXTRA_URI);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            getWindow().getAttributes().layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        playerView = new PlayerView(this);
        playerView.setKeepContentOnPlayerReset(false);
        root.addView(playerView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        ImageButton close = new ImageButton(this);
        close.setImageResource(R.drawable.ic_local_media_close);
        close.setBackgroundResource(android.R.color.transparent);
        close.setContentDescription(getString(R.string.local_media_close));
        int size = Math.round(48 * getResources().getDisplayMetrics().density);
        FrameLayout.LayoutParams closeParams = new FrameLayout.LayoutParams(size, size, Gravity.TOP | Gravity.START);
        root.addView(close, closeParams);
        close.setOnClickListener(v -> finish());
        // Keep the close button with the player controls.
        playerView.setControllerVisibilityListener(
            (PlayerView.ControllerVisibilityListener) visibility -> close.setVisibility(visibility)
        );

        // Keep video and controls clear of cutouts and of system bars when the
        // user swipes them in.
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            Insets safe = insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        setContentView(root);

        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        bars.hide(WindowInsetsCompat.Type.systemBars());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        videoUri = intent.getStringExtra(EXTRA_URI);
    }

    @Override
    protected void onStart() {
        super.onStart();
        SessionToken token = new SessionToken(this, new ComponentName(this, LocalMediaPlaybackService.class));
        ListenableFuture<MediaController> future = new MediaController.Builder(this, token).buildAsync();
        controllerFuture = future;
        future.addListener(
            () -> {
                if (controllerFuture != future) {
                    return;
                }
                try {
                    controller = future.get();
                } catch (ExecutionException | InterruptedException e) {
                    finish();
                    return;
                }
                playerView.setPlayer(controller);
            },
            ContextCompat.getMainExecutor(this)
        );
    }

    @Override
    protected void onStop() {
        // Back or close: the video is done. Leaving the app pauses it.
        boolean finishing = isFinishing();
        boolean pausing = !finishing && !isChangingConfigurations();
        String uri = videoUri;
        ListenableFuture<MediaController> future = controllerFuture;
        playerView.setPlayer(null);
        controllerFuture = null;
        controller = null;
        if (future != null) {
            // The controller may still be connecting; clean up once it is.
            future.addListener(
                () -> {
                    if (future.isDone() && !future.isCancelled()) {
                        try {
                            MediaController connected = future.get();
                            if (isOwnVideo(connected, uri)) {
                                if (finishing) {
                                    connected.stop();
                                    connected.clearMediaItems();
                                } else if (pausing && controllerFuture == null) {
                                    // Skipped when the user already came back.
                                    connected.pause();
                                }
                            }
                        } catch (ExecutionException | InterruptedException ignored) {
                            // Nothing connected, so nothing to clean up.
                        }
                    }
                    MediaController.releaseFuture(future);
                },
                ContextCompat.getMainExecutor(this)
            );
        }
        super.onStop();
    }

    /** Whether the player still has this activity's video, not something played since. */
    private static boolean isOwnVideo(Player player, String uri) {
        MediaItem item = player.getCurrentMediaItem();
        return (
            item != null &&
            item.mediaMetadata.extras != null &&
            "video".equals(item.mediaMetadata.extras.getString(LocalMediaPlugin.EXTRA_KIND)) &&
            (uri == null || uri.equals(item.mediaId))
        );
    }
}
