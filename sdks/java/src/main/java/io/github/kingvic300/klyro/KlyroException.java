package io.github.kingvic300.klyro;

/**
 * Klyro refused a call, or could not be reached (status 0, code "network"). After a network error the call may still have gone
 * through: send it again with the same idempotencyKey.
 */
public final class KlyroException extends RuntimeException {
    private static final long serialVersionUID = 1L;
    private final int status;
    private final String code;

    KlyroException(int status, String code, String message, Throwable cause) {
        super(message, cause);
        this.status = status;
        this.code = code;
    }

    /** The HTTP status, or 0 when Klyro could not be reached. */
    public int status() {
        return status;
    }

    /** What went wrong, such as "insufficient_balance". Codes are never renamed. */
    public String code() {
        return code;
    }
}
