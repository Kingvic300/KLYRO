<?php

declare(strict_types=1);

namespace Klyro;

/**
 * Klyro refused a call, or could not be reached (status 0, code 'network'). After a network error the call may still have gone
 * through: send it again with the same idempotencyKey.
 */
final class KlyroException extends \RuntimeException
{
    public function __construct(public readonly int $status, public readonly string $errorCode, string $message)
    {
        parent::__construct($message, $status);
    }
}
