import type {Metadata} from "next";
import DocFooter from "@/app/components/DocFooter";
import {CONTACT_EMAIL, DISCORD_URL} from "@/app/config/external-links";

// A fixed date, changed by hand with the text. It used to be `new Date()`, which showed
// today's date on a page that had not changed.
const LAST_UPDATED = "December 5, 2026";

export const metadata: Metadata = {
    title: "Privacy Policy — Werewolf AI",
    description: "What AIWerewolf.net collects, why, and what it never does with your data.",
    alternates: { canonical: "/privacy" },
};

export default function PrivacyPolicy() {
  return (
    <article className="content-doc">
      <span className="doc-kicker"><span className="pip" />Legal · Privacy</span>
      <h1 className="doc-title">Privacy Policy</h1>
      <p className="doc-meta">Last updated: {LAST_UPDATED}</p>

      <h2>Introduction</h2>
      <p>
        Welcome to <strong>AIWerewolf.net</strong>. This policy explains how I handle your data.
      </p>
      <p>
        The short version: I use your data to run the game and to keep free play to one free budget per
        person. Nothing is sold, shared for advertising, or used to follow you on other sites.
      </p>

      <h2>What I Collect</h2>
      <ul className="doc-list">
        <li><b>Authentication:</b> I use Google and GitHub OAuth for sign-in. I store your public name,
          email address, and profile picture to identify your account and manage game progress.</li>
        <li><b>Game data:</b> Your game messages, actions, and usage statistics are stored in Firebase
          Firestore to run the game and track spending.</li>
        <li><b>Payments (Paid tier only):</b> Payments are processed entirely by Stripe. I never see,
          store, or have access to your card numbers or payment details. I only receive confirmation that
          a payment was made and the amount.</li>
        <li><b>Voice:</b> If you dictate a message, the recording is sent to a speech-to-text provider and
          only the text is kept.</li>
        <li><b>Feature use:</b> I record which features are used (the options a game was created with,
          a portrait redrawn, a line read aloud) to see what is worth building. These records stay in
          the game&apos;s own database.</li>
        <li><b>Device check:</b> When you ask for free play. See the next section.</li>
      </ul>

      <h2 id="device-check">The Device Check</h2>
      <p>
        Free play costs me real money for every AI reply, so it is given once per person: a guest gets
        one free game, and an account gets a free budget each day. The device check is how the site
        notices the same person coming back as a new guest or under a new account.
      </p>
      <p>
        <b>When it runs.</b> When you start a game as a guest, and when you are signed in (then at most
        once a day per browser). If you only read the public pages, such as the home page, the rules or
        this policy, nothing below is read or stored. The check is a condition of free play: there is no
        way to play without it.
      </p>
      <p><b>What it reads and stores.</b></p>
      <ul className="doc-list">
        <li><b>A random browser id</b>, kept in a cookie and in the browser&apos;s local storage for up to
          two years. A guest also gets a second cookie that names their guest game.</li>
        <li><b>Browser and hardware details:</b> graphics card vendor and model (WebGL), a hash of a small
          test image drawn by your browser (canvas), operating system and its version, browser and its
          major version, whether it is a mobile device, screen width and height, colour depth, pixel
          ratio, time zone, languages, number of processor cores, device memory, and touch points.</li>
        <li><b>Your IP address</b>, and the approximate location derived from it by the hosting provider:
          country, region, city and time zone.</li>
        <li><b>The type of network your IP address belongs to:</b> a mobile carrier, a datacenter (which
          includes VPNs and relays), or neither, and for the first two the number of the network that
          owns the address. It is looked up in a table that is part of the site: your address is not
          sent to anyone for this.</li>
        <li><b>The links between these:</b> which accounts and guests were seen on which browser id,
          which browser ids were seen from which IP address, and which browser ids share the same
          hardware details.</li>
      </ul>
      <p>
        <b>What it is used for.</b> To count free play per browser as well as per account, to give a
        guest one free game per device, and to hand a browser that has lost its id the one it had before
        when it returns from the same IP address within twelve hours. A guest whose browser has lost its
        cookie within an hour of starting gets their game back when the IP address and all the browser
        and hardware details are the same. An address that many people share
        at once, a mobile carrier&apos;s or a datacenter&apos;s, is never used to connect two browsers; that
        is what the type of network is for. When an account is new, and again when it signs in on a
        browser, the site also works out whether it looks like a second account of a person who
        already has one: the same browser id, or two of the same hardware details, the same IP address
        within a week, and an email name that differs from another account&apos;s only by a number at the
        end. The answer is recorded on the account: the other account it appears to belong with, or
        that the browser hides too much to tell (a VPN together with a browser that masks the
        device). Accounts recorded as one person share one amount of free play where free play is a
        one-time amount. I also read these records by hand
        when one person appears to be running many accounts. They are used only on this site, never
        shared, and never used for advertising.
      </p>
      <p>
        <b>Legal basis.</b> My legitimate interest in preventing abuse of free play (GDPR Article 6(1)(f)).
        You can object by writing to me; see Contact below.
      </p>
      <p>
        <b>How long it is kept.</b> The records of a browser id, an IP address and a set of hardware
        details are deleted 180 days after they were last seen. Your account keeps the browser ids, IP
        addresses, the last approximate location and type of network it was seen with, and the answer of
        the check described above, for as long as the account exists.
      </p>

      <h2>Third-Party Services</h2>
      <ul className="doc-list">
        <li><b>Firebase (Google Cloud):</b> Stores all application data — user accounts and games.
          Protected by Google&apos;s security protocols.</li>
        <li><b>Stripe:</b> Handles payment processing for the Paid tier. Stripe has its own{" "}
          <a className="link" href="https://stripe.com/privacy" target="_blank" rel="noopener noreferrer">privacy policy</a>.</li>
        <li><b>AI providers (OpenAI, Anthropic, Google, etc.):</b> Game messages are sent to AI providers
          to generate bot responses. All tiers run on our own provider accounts — you never supply
          API keys.</li>
        <li><b>Content screening (typesafe.ai, OpenAI):</b> Text you type into the game is checked by
          an automated classifier before it is used, and the same services help choose which bot answers
          next.</li>
        <li><b>Vercel:</b> Hosts the site and sees your IP address, like any web host.</li>
        <li><b>BetterStack:</b> I use BetterStack for application logging with a 3-day log retention
          period. Logs may contain game activity data but are automatically deleted after 3 days.</li>
      </ul>

      <h2>What I Don&apos;t Do</h2>
      <ul className="doc-list">
        <li>I don&apos;t sell or share your data with anyone for marketing or commercial purposes.</li>
        <li>I don&apos;t use third-party analytics, advertising or tracking tools.</li>
        <li>I don&apos;t use your data to train AI models or for any research outside of this project.</li>
      </ul>

      <h2>Cookies</h2>
      <p>
        The site uses a session cookie from NextAuth for authentication. No third-party tracking cookies
        are used.
      </p>
      <p>
        The device check sets a browser id cookie, and a guest cookie for a guest, only when you ask for
        free play. See <a className="link" href="#device-check">The Device Check</a> above.
      </p>

      <h2>Contact</h2>
      <p>
        If you have questions about this policy, or want your data removed, email{" "}
        <a className="link" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> or ask on{" "}
        <a className="link" href={DISCORD_URL} target="_blank" rel="noopener noreferrer">Discord</a>.
        Removal is done by hand: I delete your account, your games, and the device, IP address and
        hardware records linked to it.
      </p>

      <DocFooter />
    </article>
  );
}
