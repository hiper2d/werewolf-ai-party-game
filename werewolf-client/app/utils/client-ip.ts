import {headers} from "next/headers";

/**
 * The client's public IP. Vercel overwrites `x-forwarded-for` at the edge and refuses to
 * forward externally supplied values, so unlike the device id this one cannot be spoofed
 * from the client. `x-vercel-forwarded-for` is the same value but survives a proxy in
 * front of Vercel, so it is preferred when present.
 */
export async function readClientIp(): Promise<string | undefined> {
    const h = await headers();
    const raw = h.get('x-vercel-forwarded-for')
        || h.get('x-forwarded-for')
        || h.get('x-real-ip')
        || '';
    // x-forwarded-for may be a comma-separated chain; the client is the first entry.
    const first = raw.split(',')[0]?.trim();
    return first || undefined;
}
