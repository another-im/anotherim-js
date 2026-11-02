package android.webkit;

/**
 * A WebResourceError for the tests (RendererGuardRoboTest): its constructor
 * is the framework's own, package-private, so this lives in its package.
 */
public final class TestWebResourceError extends WebResourceError {
    private final int code;
    private final CharSequence description;

    public TestWebResourceError(int code, CharSequence description) {
        this.code = code;
        this.description = description;
    }

    @Override
    public int getErrorCode() {
        return code;
    }

    @Override
    public CharSequence getDescription() {
        return description;
    }
}
