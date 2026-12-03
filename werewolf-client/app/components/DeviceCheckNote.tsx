import Link from 'next/link';

/**
 * The one line next to a button that asks for free play (Play as a guest, Sign in): the
 * moment the device check runs (DeviceProvider, resolveGuestForRequest). The wording is
 * part of what /privacy promises, so change both together.
 */
export default function DeviceCheckNote({className = '', onNavigate}: {className?: string; onNavigate?: () => void}) {
    return (
        <p className={`m-0 text-[12px] leading-[1.5] text-[var(--fg-2)] ${className}`}>
            Free play uses a device check to stop repeat sign-ups.{' '}
            <Link href="/privacy#device-check" onClick={onNavigate} className="underline underline-offset-2 hover:text-[var(--fg-0)]">What it reads</Link>
        </p>
    );
}
