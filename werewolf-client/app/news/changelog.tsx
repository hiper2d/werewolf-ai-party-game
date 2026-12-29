import {type ReactNode} from "react";
import {DISCORD_URL} from "@/app/config/external-links";

export interface ChangelogEntry {
    id: string;
    date: string;
    tags: string[];
    title: string;
    body: ReactNode;
    media: { label: string; youtubeId?: string; images?: { src: string; alt: string }[] } | null;
    links: { label: string; href: string }[];
}

export const CHANGELOG: ChangelogEntry[] = [
    {
        id: "equal-split-with-friends", date: "Dec 2026", tags: ["Community"],
        title: "Playing with friends: the cost is now split equally",
        body: (<>When you play with friends, the cost of the game&apos;s AI is now <strong>split equally</strong>{" "}
            between the players. On Free, your share comes from your $3 of daily free play. On Paid, it comes from
            your balance.
            <br/><br/>
            If someone runs out, <strong>they keep playing</strong> and the others cover the cost. Before, one player
            running out could stop the game for everybody. Now it stops only when nobody has anything left, or when a
            player who shares the cost has been away for more than ten minutes.
            <br/><br/>
            Your profile now shows how much free play you have <strong>left today</strong>. It goes back to $3 every
            day at midnight UTC, up to $12 a month.
            <br/><br/>
            This replaces the old rule where a Paid player covered the whole table.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}, {label: "Read the rules", href: "/rules"}],
    },
    {
        id: "kimi-k3-2-flash", date: "Dec 2026", tags: ["Models"],
        title: "Kimi K3.2 Flash joins the game, and Free gets four bigger models to try",
        body: (<>Moonshot&apos;s <strong>Kimi K3.2 Flash</strong> is now in the model picker, next to Kimi K3.1 Pro.
            It&apos;s quick: in our runs it answers a turn in about two seconds and writes a 15-character cast in
            about half a minute. It costs $0.30 per million input tokens and $1.20 per million output. On Paid you
            can use it for any bot and for the Game Master.
            <br/><br/>
            <strong>Free</strong> accounts can now also seat one bot of each of these in a game:{" "}
            <strong>Kimi K3.2 Flash</strong>, <strong>Gemini Helium</strong>, <strong>GPT-6.2 Sol</strong> and{" "}
            <strong>Sakana Fugu Max 2</strong>. We&apos;re measuring what they cost in real games, so this list may
            change.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "claude-5-6-opus-sonnet", date: "Dec 2026", tags: ["Models"],
        title: "Claude Opus 5.6 and Sonnet 5.6 replace the 5.5 models",
        body: (<>Anthropic&apos;s <strong>Claude Opus 5.6</strong> and <strong>Claude Sonnet 5.6</strong> take over
            the Opus and Sonnet slots in the model picker, for bots and the Game Master. Both are the{" "}
            <strong>same price</strong> as the 5.5 models they replace: $4 per million input tokens and $20 per
            million output for Opus, $2 and $10 for Sonnet. Games already running on Opus or Sonnet move over on
            their next turn, and the bots keep what they were thinking. Both are part of Paid.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "play-with-friends", date: "Dec 2026", tags: ["Community", "Guides", "Models"],
        title: "Play with friends, six free stories, and Fugu Max 2",
        body: (<>You can now <strong>play with friends</strong>. Invite them from the preview before the game
            starts, or give a friend a bot&apos;s place in a running game: each link is for one character. Everybody
            plays their own role, votes and acts at night on their own screen, and the host moves the game on.
            Any account can host. A player on Paid covers the table and everybody on Free plays free; when nobody
            is on Paid, the cost is split equally between the players, each from their own free play.
            <br/><br/>
            <strong>Six ready-made stories</strong> are free for every account: the first three, plus{" "}
            <strong>Last Call at the Saloon</strong>, <strong>Pirates of the Marigold</strong> and{" "}
            <strong>The Drowned Town</strong>. Each starts in one click, in 14 languages, with the opening already
            voiced, and the three new ones can be played at 8, 10 or 12 players. A Free account also creates{" "}
            <strong>its own games</strong> on the low-cost models; the larger models are part of Paid.
            <br/><br/>
            In the model picker, <strong>Sakana Fugu Max 2</strong> replaces Fugu Max at about half the price: $1 per
            million input tokens and $4.50 per million output.</>),
        media: null,
        links: [{label: "Play a story", href: "/games/start"}],
    },
    {
        id: "gpt-6-3-astra", date: "Dec 2026", tags: ["Models"],
        title: "GPT-6.3 Astra replaces GPT-6.2 Astra",
        body: (<>OpenAI&apos;s <strong>GPT-6.3 Astra</strong> takes over the Astra slot in the model picker, for bots
            and the Game Master. It&apos;s the <strong>same price</strong> as 6.2 Astra: $8 per million input tokens
            and $40 per million output. In our runs it picks a vote in about two seconds and writes an 8-character
            cast in under five. It stays on the paid tier. Bots already set to Astra switch to 6.3 on their next
            turn, so existing lobbies need no changes.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "minimax-m4-glm-5-4", date: "Dec 2026", tags: ["Models"],
        title: "MiniMax M4 joins the picker, GLM-5.4 replaces GLM-5.3",
        body: (<>Two model updates this week. <strong>MiniMax M4</strong>, MiniMax&apos;s new flagship, is
            in the model picker next to M3.1 Flash, for bots and the Game Master. In our runs it answers a
            turn in two to three seconds. It costs $0.80 per million input tokens and $3.10 per million
            output, and on the free tier you can seat up to <strong>three</strong> M4 bots in a game.
            Z.AI&apos;s <strong>GLM-5.4</strong> takes over the GLM slot at the <strong>same price</strong> as
            the 5.3 it replaces, and your existing games pick up the new version automatically. On the free
            tier GLM-5.4 starts at one bot per game until we have measured what a turn of the new model
            costs. M3.1 Flash and GLM-5.3 Flash stay as they are.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "gemini-4-neon", date: "Nov 2026", tags: ["Models"],
        title: "Gemini 4 Neon joins the picker",
        body: (<>Google&apos;s <strong>Gemini 4 Neon</strong> is now in the model picker, next to Gemini 4 Argon,
            for bots and the Game Master. In our runs it answers a vote in about ten seconds and writes a full
            15-player cast in under two minutes, so it can also be drawn as a Random player. It costs $3 per
            million input tokens and $15 per million output, and it&apos;s available on the{" "}
            <strong>paid tier</strong>.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "gpt-6-2", date: "Nov 2026", tags: ["Models"],
        title: "GPT-6.2 Astra and GPT-6.2 Sol replace GPT-6 Astra and GPT-6.1 Sol",
        body: (<>OpenAI&apos;s <strong>GPT-6.2</strong> takes over both top GPT slots in the model picker, for bots
            and the Game Master. <strong>GPT-6.2 Astra</strong> is <strong>20% cheaper</strong> than GPT-6 Astra —
            $8 per million input tokens and $40 per million output, down from $10 and $50.
            <strong> GPT-6.2 Sol</strong> costs the same as 6.1 Sol. Both are on the paid tier, as before. Bots
            already set to Astra or Sol switch to 6.2 on their next turn; nothing to change in existing lobbies.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "gemini-4-hydrogen", date: "Nov 2026", tags: ["Models"],
        title: "Gemini 4 Hydrogen replaces Gemini 3.8 Flash",
        body: (<>Google&apos;s <strong>Gemini 4 Hydrogen</strong> takes over the Gemini Flash slot in the model picker,
            for bots and the Game Master. It is the second Gemini 4 model in the game after Argon, and in our runs it
            answers a vote in about four seconds. It also costs <strong>twice as much</strong> as 3.8 Flash: $1.50
            per million input tokens and $7.50 per million output. For that reason free-tier players can now seat
            <strong> one Hydrogen bot per game</strong>, where 3.8 Flash allowed three. Bots already set to Gemini
            Flash switch to Hydrogen on their next turn; a free game that already has several of them keeps
            playing.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "fable-5-2", date: "Nov 2026", tags: ["Models"],
        title: "Claude Fable 5.2 replaces Claude Fable 5.1",
        body: (<>Anthropic&apos;s <strong>Claude Fable 5.2</strong> takes over the Fable slot in the model picker,
            for bots and the Game Master. It&apos;s <strong>20% cheaper</strong> than Fable 5.1 — $8 per million input tokens and $40 per million
            output, down from $10 and $50 — and still always-on
            reasoning, still Anthropic&apos;s most capable model, still paid tier only. Bots already set to Fable
            switched over automatically; nothing to change in existing lobbies.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "game-language", date: "Oct 2026", tags: ["Languages"],
        title: "Play in your own language: 14 languages on the new-game form",
        body: (<>The new-game form has a <strong>Language</strong> picker. Pick one of <strong>14 languages</strong> —
            Spanish, Portuguese, French, German, Italian, Dutch, Polish, Ukrainian, Russian, Turkish, Japanese, Korean
            and Chinese, besides English — and the whole game is played in it: the story and the cast, every bot&apos;s
            messages, the Game Master&apos;s narration and day summaries, the night and vote announcements, the game-over
            and post-game lines. The cast is named in that language&apos;s script too, so a Japanese village has
            Japanese names and a Russian one Russian names. Voices read the lines in the chosen language, and the
            microphone transcribes you in it. The site itself stays in English; the game is what changes. English
            games are exactly what they were.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "gpt-6-1-terra", date: "Oct 2026", tags: ["Models"],
        title: "GPT-6.1 Terra replaces GPT-5.6 Terra at half the price",
        body: (<>OpenAI&apos;s <strong>GPT-6.1 Terra</strong> takes over the main GPT slot in the model picker. It is
            <strong> half the price</strong> of the 5.6 Terra it replaces: $1 per million input tokens and $5 per
            million output, which puts Terra back where it belongs, between Sol and Luna. Games that already have
            Terra bots switch to 6.1 on their next turn, and in our runs it answers as quickly as Luna. Free-tier
            players can still run <strong>one Terra bot per game</strong>; that cap is likely to loosen once the new
            price has been measured over real games.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "kimi-k3-1", date: "Oct 2026", tags: ["Models"],
        title: "Kimi K3.1 Pro replaces K3, and a Highspeed version joins the paid tier",
        body: (<>Moonshot&apos;s <strong>Kimi K3.1 Pro</strong> takes over the Kimi slot in the model picker at a
            <strong> third less</strong> than K3: $2 per million input tokens and $10 per million output. Games
            that already have Kimi bots switch to K3.1 on their next turn. Free-tier bonus: Kimi, until now
            paid-only, can play as <strong>one bot per game</strong> on the free tier. For the paid tier there is
            also <strong>Kimi K3.1 Pro Highspeed</strong>: the same model served about <strong>twice as fast</strong>,
            at twice the price ($4 and $20). Pick it when you want Kimi&apos;s reasoning without the wait.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "crypto-payments", date: "Oct 2026", tags: ["Payments"],
        title: "More ways to pay: crypto and Google Pay",
        body: (<>Adding balance now offers more payment options, including <strong>crypto (USDC)</strong> and
            <strong> Google Pay</strong>. If your card didn&apos;t go through before, give it another try.</>),
        media: null,
        links: [{label: "Add balance", href: "/profile"}],
    },
    {
        id: "nano-banana-2-1", date: "Oct 2026", tags: ["Design", "Models"],
        title: "Portraits and illustrations now drawn by Gemini Nano Banana 2.1",
        body: (<>Every picture in the game — the cast portraits, the welcome and night scenes and the mid-day
            illustrations — is now drawn by Google&apos;s <strong>Nano Banana 2.1</strong>, the new version of the
            image model we used before. Faces are more consistent across a cast, the grid comes back cleaner,
            and a portrait sheet draws in <strong>about half the time</strong>. It&apos;s also cheaper: a sheet costs
            about 15% less and an illustration about half of what it did, which counts against your free-tier
            budget and your balance alike. Existing games keep their pictures; new previews and rerolls use the
            new model.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "gemini-4-argon", date: "Oct 2026", tags: ["Models"],
        title: "Gemini 4 Argon and Muse Wonder join the picker, and the free tier gets Argon and Sonnet 5.5",
        body: (<>Google&apos;s new flagship reasoning model, <strong>Gemini 4 Argon</strong>, is in the model
            picker. It sits above Gemini 3.1 Pro, which stays available, and costs <strong>less than Pro</strong> at
            launch: $2 per million input tokens and $10 per million output. Google doubles those rates on
            December 1, and the game will follow. Meta&apos;s <strong>Muse Wonder 1.0</strong>, the bigger sibling
            of Muse Spark, is in too, on the paid tier at $4 and $20. Free-tier bonus: Argon and
            <strong> Claude Sonnet 5.5</strong>, until now paid-only, can each play as <strong>one bot per
            game</strong> on the free tier. Try them while it lasts.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "haiku-5-5", date: "Oct 2026", tags: ["Models"],
        title: "Claude Haiku 5.5: ten times cheaper and much faster",
        body: (<>Anthropic&apos;s <strong>Claude Haiku 5.5</strong> replaces Claude 4.5 Haiku in the model picker.
            It costs <strong>a tenth</strong> of what 4.5 did and answers far faster: in our tests a bot&apos;s
            vote came back in about <strong>7 seconds instead of 28</strong>, and a full 15-character story in
            71 seconds instead of 113. Games that already have Haiku bots switch to 5.5 on their next turn, and
            those bots keep the reasoning from their earlier turns. On the free tier, the one-Haiku-per-game limit
            is gone: you can fill the whole lobby with it.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "gpt-6-1-sol", date: "Sep 2026", tags: ["Models"],
        title: "GPT-6.1 Sol replaces GPT-6 Sol",
        body: (<>OpenAI&apos;s <strong>GPT-6.1 Sol</strong> takes over the Sol slot in the model picker, at the
            <strong> same price</strong> as GPT-6 Sol. Games that already have Sol bots switch to 6.1 on their
            next turn. Pick it for any bot or the Game Master when you set up a lobby. Like GPT-6 Sol, it&apos;s
            available on the paid tier.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "sonnet-5-5", date: "Sep 2026", tags: ["Models"],
        title: "Claude Sonnet 5.5 replaces Claude Sonnet 5",
        body: (<>Anthropic&apos;s <strong>Claude Sonnet 5.5</strong> takes over the Sonnet slot in the model picker,
            at the <strong>same price</strong> as Sonnet 5. Games that already have Sonnet bots switch to 5.5 on
            their next turn, and those bots keep the reasoning from their earlier turns. Pick it for any bot or the
            Game Master when you set up a lobby. Like Sonnet 5, it&apos;s available on the paid tier.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "gemini-voices-3-8", date: "Sep 2026", tags: ["Models", "Fixes"],
        title: "Faster, cheaper Gemini voices",
        body: (<>The Gemini voice set now runs on <strong>Gemini 3.8 Flash-Lite TTS</strong>. A line comes back
            about <strong>2.5x faster</strong> and costs about <strong>a quarter</strong> of what it did. Voice
            styles like &ldquo;quietly&rdquo; and &ldquo;softly&rdquo; no longer fail or come out as a whisper.
            Three Gemini voices were also cast as the wrong gender: <strong>Sadachbia</strong> and
            <strong> Schedar</strong> are male, <strong>Gacrux</strong> is female. New games cast them
            correctly.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "model-refresh-sep-2026", date: "Sep 2026", tags: ["Models"],
        title: "Claude 5.5 Opus, GPT-6 Sol and Luna, and Grok 4.7",
        body: (<>New models in the picker: <strong>Claude 5.5 Opus</strong>, <strong>GPT-6 Sol</strong>,
            <strong> GPT-6 Luna</strong> and <strong>Grok 4.7</strong>. Opus is 20% cheaper than before, and
            Sol and Luna cost half.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "jev-router-and-themes", date: "Sep 2026", tags: ["Design", "Models"],
        title: "A faster hand on who speaks next, and four new looks",
        body: (<>Two changes to the table. First, <strong>who replies next</strong> in a discussion is now decided
            by <strong>Jev</strong>, a small sub-second judge model from typesafe.ai, instead of a full Game Master
            turn. After every message it scores how much each bot wants to answer, and the game composes the set
            from those scores: two to five speakers, with one or two seats always reserved for the
            <strong> quietest bots</strong> so nobody fades out of the conversation. The hand-off is quicker, it
            costs a fraction of a cent, and the Game Master keeps its budget for narrating.
            <br/><br/>
            Second, the theme toggle in the top bar is now a <strong>menu with six looks</strong>. Joining Dark and
            Light: <strong>Blood Moon</strong>, near-black with a crimson accent; <strong>Moonlit Forest</strong>,
            deep pine greys under a pale moon; <strong>Candlelight</strong>, warm parchment for daytime play; and
            <strong> Noir Terminal</strong>, pure greyscale with one amber signal, high contrast and easy on OLED
            screens. Your pick is remembered on this device.</>),
        media: {
            label: "The new theme menu",
            images: [
                {src: "/news/theme-menu.jpg", alt: "The theme menu open over a Blood Moon game: Dark, Light, Blood Moon, Moonlit Forest, Candlelight and Noir Terminal, each with a colour swatch"},
            ],
        },
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "mistral-reasoning", date: "Sep 2026", tags: ["Models"],
        title: "Mistral thinks now, and the lineup shrinks to two",
        body: (<>The two Mistral seats that remain, <strong>Mistral Medium 3.5</strong> and
            <strong> Mistral 4 Small</strong>, now <strong>reason on every turn</strong> like the rest of the
            catalog, and keep their private train of thought across the whole game. Until today they were the
            only models at the table playing without it. <strong>Mistral Large 3</strong> and
            <strong> Magistral Medium 1.2</strong> are gone: Mistral retired both over the summer, and Magistral
            had quietly become an alias of Medium 3.5 on their side anyway. Bots in existing games on those two
            move to Small (free tier) or Medium (paid tier), nothing for you to do. One side effect of the
            reasoning tokens: Medium 3.5 is now <strong>paid tier only</strong>, while Small stays unlimited on
            the free tier.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}, {label: "Models", href: "/models"}],
    },
    {
        id: "meta-muse-spark-deepseek-v41", date: "Sep 2026", tags: ["Models"],
        title: "Meta joins the table, and DeepSeek Flash moves to V4.1",
        body: (<>A brand-new provider and a refreshed one. <strong>Meta&apos;s Muse Spark 1.3</strong>, served from
            Meta&apos;s own Model API, is our twelfth provider and is available for bots and the Game Master. It
            reasons on every turn like the rest of the catalog and keeps its private chain of thought across the
            whole game, the way Grok does. At $1.25 / $4.25 per million tokens it lands in the
            <strong>free tier</strong> with up to three seats per game; paid tier seats as many as you like. We use
            the standard, private endpoint, not the discounted one that lets Meta train on your games.
            <br/><br/>
            The <strong>DeepSeek Flash</strong> seat now runs <strong>V4.1</strong>, and it got cheaper: off-peak it
            bills $0.15 in / $0.60 out per million tokens, down from $0.22 / $0.66. Nothing to change on your side,
            games already using Flash pick it up on their next turn. DeepSeek Pro&apos;s prices are unchanged, and
            DeepSeek has confirmed Pro stays available past mid-September.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}, {label: "Models", href: "/models"}],
    },
    {
        id: "free-tier-daily-cap", date: "Sep 2026", tags: ["Free tier"],
        title: "A dollar cap instead of a game cap",
        body: (<>The free tier now comes with <strong>$5 of AI a day</strong> and <strong>$20 a month</strong> on the
            platform&apos;s keys, and everything counts against it — bot turns, the Game Master, previews, portraits,
            illustrations and voices. When it&apos;s used up, a running game <strong>pauses</strong> with a clear
            message rather than breaking: it picks up again after midnight UTC, or right away once you add funds.
            The old limit on chat resets is gone. Five games a day stays, so does one portrait reroll per free
            game, and the model bands haven&apos;t moved. Paid tier is unchanged: no caps, your balance is the
            limit.</>),
        media: null,
        links: [{label: "See your allowance", href: "/profile"}],
    },
    {
        id: "gpt-6-astra", date: "Sep 2026", tags: ["Models"],
        title: "GPT-6 Astra joins the picker",
        body: (<>OpenAI&apos;s new flagship <strong>GPT-6 Astra</strong> is available for bots and the Game
            Master, one step above GPT-5.6 Sol. It reasons on every turn like the rest of the GPT-5.6 family,
            and it is the most expensive OpenAI option in the game — $10 / $50 per million tokens — so it is
            <strong> paid tier only</strong>. The rest of the family stays exactly as it was:
            <strong> Sol</strong>, <strong>Terra</strong> and <strong>Luna</strong> keep their slots and their
            prices, and no existing bot changes model.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "reframe-portraits", date: "Sep 2026", tags: ["Design"],
        title: "Reframe any portrait",
        body: (<>Every cast is drawn on <strong>one sheet</strong>, and the game cuts each character out of it.
            When a cut lands badly — half a forehead, a neighbour&apos;s shoulder — you can now fix it yourself:
            open a portrait, <strong>move and resize the card frame</strong> on the sheet, then place the
            <strong> round avatar</strong> inside the card. Nothing is redrawn and nothing is charged; the
            new crop shows up everywhere the character appears. It works on the new-game preview and on
            character cards during a game, and the preset mannequins get their own sheet to reframe too.
            The preview page itself was redesigned along the way, with grouped settings and a compact cast
            list. Portraits drawn before this update keep their original crop.</>),
        media: {
            label: "reframing a portrait",
            images: [
                {src: "/news/reframe-portrait.jpg", alt: "The reframe editor: Dracula's card frame on the drawn sheet, the avatar circle inside the card, and the resulting card and avatar"},
            ],
        },
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "fable-5-1-gemini-3-8", date: "Sep 2026", tags: ["Models"],
        title: "Claude Fable 5.1 and Gemini 3.8 Flash",
        body: (<>Two slots move up a version, both at the <strong>same price</strong> as before. Anthropic&apos;s
            <strong> Claude Fable 5.1</strong> replaces Claude Fable 5 for bots and the Game Master — still
            always-on reasoning, still Anthropic&apos;s most capable model, still paid tier only. Google&apos;s
            <strong> Gemini 3.8 Flash</strong> takes over the Flash slot from 3.7 Flash, and stays on the free
            tier. Bots already set to either model switched over automatically; nothing to change in existing
            lobbies.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "glm-flash-qwen-38", date: "Aug 2026", tags: ["Models"],
        title: "Two new cheap reasoners, and two price drops",
        body: (<><strong>GLM-5.3 Flash</strong> joins the picker — Z.AI&apos;s budget sibling of GLM-5.3, with
            the same always-on reasoning at a fraction of the price. It&apos;s unlimited on the free tier.
            <strong> Qwen3.8 Flash</strong> takes over the Qwen Flash slot from 3.7 Flash, with a larger 128k
            output window. (Qwen3.7 Plus is retired; any bots still using it now play as Qwen3.8 Flash.)
            On the pricing side, good news for paid players: <strong>GPT-5.6 Sol</strong> got cheaper —
            $4 / $20 per million tokens, down from $5 / $30 — and <strong>DeepSeek</strong> now bills its
            off-peak rate all weekend (Beijing time), so Saturday and Sunday games skip the 2× peak
            surcharge entirely.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "cinematic-mode", date: "Aug 2026", tags: ["Design"],
        title: "Cinematic Mode",
        body: (<>Watch the discussion play out as a scene: when a character speaks, their
            <strong> portrait card</strong> rises over the chat and their line types out in a
            <strong> speech bubble</strong> — with a voice button to hear it read aloud. Step through
            speakers or replay the latest exchange anytime with the <strong>▶ Cinematic</strong> button.
            The game screen also got a facelift: a thematic backdrop with drifting fog behind the chat,
            and refreshed role cards.</>),
        media: {
            label: "cinematic mode in action",
            images: [
                {src: "/news/cinematic-mode-stage.jpg", alt: "A character card and speech bubble over the chat"},
                {src: "/news/cinematic-mode-role-card.jpg", alt: "The refreshed Werewolf role card"},
            ],
        },
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "themed-avatars", date: "Aug 2026", tags: ["Design"],
        title: "Every game gets its own art",
        body: (<>Added <strong>player avatars</strong> and <strong>story illustrations</strong> to each game,
            drawn in a style matching your theme. Click any avatar to see the character&apos;s story, play
            style, and model.</>),
        media: {
            label: "themed avatars in action",
            images: [
                {src: "/news/themed-avatars-table.jpg", alt: "A Lord of the Rings table with themed avatars"},
                {src: "/news/themed-avatars-card.jpg", alt: "Frodo's character card"},
                {src: "/news/themed-avatars-scene.jpg", alt: "A generated scene in the Game Master's message"},
            ],
        },
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "glm-5-3", date: "Aug 2026", tags: ["Models"],
        title: "GLM-5.3 replaces GLM-5.2",
        body: (<>Z.AI&apos;s <strong>GLM-5.3</strong> takes over the GLM slot in the model picker, at the
            <strong> same price</strong> as the 5.2 it replaces. It always reasons before answering — same
            as before, just a sharper model doing it. Your existing games pick up the new version
            automatically. Pick it for any bot or the Game Master when you set up a lobby.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "aug-2026-model-refresh", date: "Aug 2026", tags: ["Models"],
        title: "Model refresh: Gemini 3.7 Flash, Grok 4.6, cheaper Sonnet",
        body: (<>Four updates across the roster. <strong>Gemini 3.7 Flash</strong> takes over the Flash
            slot — Google&apos;s newest Flash at <strong>half the price</strong> of 3.6 ($3.75 vs $7.50 per
            1M output tokens), so free-tier games can now seat <strong>up to 3</strong> Gemini Flash bots
            instead of 1. <strong>Grok 4.6</strong> replaces 4.5 in the Grok slot. <strong>DeepSeek V4
            Pro</strong> now runs DeepSeek&apos;s latest snapshot, and DeepSeek moved to peak/off-peak
            pricing — paid games cost about 2× during peak hours (1:00–4:00 and 6:00–10:00 UTC); free-tier
            limits are unchanged. And <strong>Claude 5 Sonnet</strong> got cheaper: down from $3/$15 to
            <strong> $2/$10</strong> per 1M tokens. Existing games pick everything up automatically.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}, {label: "See all models", href: "/models"}],
    },
    {
        id: "qwen-minimax", date: "Aug 2026", tags: ["Models"],
        title: "Two new providers: Qwen and MiniMax",
        body: (<>The roster grows to <strong>11 providers</strong>. Alibaba&apos;s Qwen arrives with three
            models: <strong>Qwen3.8 Max</strong> — the brand-new 2.4-trillion-parameter flagship with a 1M-token
            context window — plus the balanced <strong>Qwen3.7 Plus</strong> and the very cheap
            <strong> Qwen3.7 Flash</strong>. Joining them is <strong>MiniMax M3</strong>, a 1M-context reasoner
            with adaptive thinking. All four think before every answer; we tuned their reasoning budgets so
            turns stay bearable — expect them among the slower, more deliberate bots at the table. On the free
            tier: Flash is unlimited, Plus and M3 seat up to 3 bots per game, and Max is 1 per game.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}, {label: "See all models", href: "/models"}],
    },
    {
        id: "full-game-video", date: "Jul 2026", tags: ["Guides"],
        title: "New video: a full day and night of play",
        body: (<>The second tutorial video is up — a real round against <strong>11 AI bots</strong>, played
            start to finish: the day discussion, the vote, and the night phase with special roles acting in
            order. If you want to see what a game actually feels like before creating one, this is the one
            to watch. Also available on the rules page alongside the other tutorials.</>),
        media: {label: "youtube · full day and night", youtubeId: "cPpwOJtGilQ"},
        links: [{label: "Create a game", href: "/games"}, {label: "Read the rules", href: "/rules"}],
    },
    {
        id: "opus-5", date: "Jul 2026", tags: ["Models"],
        title: "Claude 5 Opus replaces Claude 4.8 Opus",
        body: (<>Anthropic&apos;s brand-new <strong>Claude 5 Opus</strong> takes over the Opus slot in the model
            picker, with or without Thinking. It&apos;s the newest flagship in the Claude line — and it&apos;s the
            <strong> same price</strong> as the 4.8 Opus it replaces, so nothing changes on the tiers. Your
            existing games pick up the new version automatically. Pick it for any bot or the Game Master when you
            set up a lobby.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "gemini-3-6-flash", date: "Jul 2026", tags: ["Models"],
        title: "Gemini Flash 3.6 and Flash Lite 3.5",
        body: (<>Google&apos;s Gemini models got a refresh: <strong>Gemini 3.6 Flash</strong> takes over the Flash
            slot, and <strong>Gemini 3.5 Flash Lite</strong> replaces 3.1 in the Lite slot. Both got
            <strong> cheaper on output</strong> — Flash drops from $9 to $7.50 per 1M tokens, and Flash Lite from
            $2.50 to $1.50 (with input up a touch, from $0.25 to $0.30). Same slots, same tiers — your existing
            games pick up the new versions automatically. Pick them for any bot or the Game Master when you set up
            a lobby.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "kimi-k3", date: "Jul 2026", tags: ["Models"],
        title: "Kimi K3 replaces Kimi K2.6",
        body: (<>Moonshot&apos;s <strong>Kimi K3</strong> takes over the Kimi slot in the model picker. The separate
            &ldquo;Thinking&rdquo; variant is gone — K3 <strong>always reasons</strong> before it answers, at full
            effort — and it brings a <strong>1M-token context window</strong>, so a Kimi bot can hold the whole
            night-by-night history of a long game. It&apos;s a much pricier model than the K2.6 it replaces, so Kimi
            is now on the <strong>paid tier only</strong> — no longer available on the free tier. Games already
            running a Kimi bot have been switched over automatically. Pick it for any bot or the Game Master when
            you set up a lobby.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "gpt-5-6", date: "Jul 2026", tags: ["Models"],
        title: "The GPT-5.6 family arrives: Sol, Terra, and Luna",
        body: (<>OpenAI&apos;s <strong>GPT-5.6</strong> family replaces GPT-5.5 and GPT-5.4-mini.
            <strong> Terra</strong> takes over the main GPT slot — and unlike GPT-5.5, it&apos;s no longer
            paid-only: free-tier players can now run one Terra bot per game. <strong>Luna</strong> replaces
            the mini slot at up to three bots per game, and <strong>Sol</strong> joins as OpenAI&apos;s new
            flagship on the <strong>paid tier</strong>. All three always reason before they answer. As a
            bonus, the free-tier rebalance also bumps <strong>Grok 4.5</strong> from one to
            <strong> three bots per game</strong>. Pick them for any bot or the Game Master when you set
            up a lobby.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "grok-4-5", date: "Jul 2026", tags: ["Models"],
        title: "Grok 4.5 replaces Grok 4.3",
        body: (<>xAI&apos;s <strong>Grok 4.5</strong> takes over the Grok slot in the model picker. The separate
            &ldquo;Thinking&rdquo; variant is gone — Grok now <strong>always reasons</strong> before it answers.
            Even better, it keeps its <strong>private train of thought between turns</strong>: a Grok bot remembers
            not just what it said, but why — its suspicions, its cover story — across the whole game. Still on the
            free tier at one Grok bot per game. Pick it for any bot or the Game Master when you set up a lobby.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "fable-5-back", date: "Jul 2026", tags: ["Models"],
        title: "Claude Fable 5 is back",
        body: (<>Anthropic has brought <strong>Claude Fable 5</strong> back, and it&apos;s returned to the model
            picker for bots and the Game Master. It&apos;s Anthropic&apos;s most capable model — it always reasons
            before it answers, which really shows when a bot has to hold a story and a bluff across a long game.
            Fable is <strong>expensive</strong>, so it&apos;s available on the <strong>paid tier only</strong> — not
            on the free tier. Pick it for any bot or the Game Master when you set up a lobby.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "sonnet-5", date: "Jun 2026", tags: ["Models"],
        title: "Claude Sonnet 5 replaces Claude 4.6 Sonnet",
        body: (<>Anthropic&apos;s <strong>Claude Sonnet 5</strong> takes over the Sonnet slot in the model picker,
            with or without Thinking. It&apos;s a clear step up for staying in character and reading the table over
            a long game — and it&apos;s the <strong>same price</strong> as the 4.6 Sonnet it replaces. Pick it for
            any bot or the Game Master when you set up a lobby.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "discord-server", date: "Jun 2026", tags: ["Community"],
        title: "We're on Discord",
        body: (<>Werewolf AI now has a <strong>Discord server</strong> — a place to share stories from your best
            games, swap strategies, send feedback and bug reports, and follow the news as the project grows.
            You&apos;ll find a <strong>Join the Discord</strong> link on the home page and pinned in the sidebar of
            every game. Come meet the other humans at the table.</>),
        media: null,
        links: [{label: "Join the Discord", href: DISCORD_URL}],
    },
    {
        id: "sakana-fugu", date: "Jun 2026", tags: ["Models"],
        title: "Sakana Fugu — a new model family",
        body: (<><strong>Sakana AI</strong> joins the table with two new models. <strong>Fugu</strong> is the
            lighter, everyday option — light enough to play on the free tier — and <strong>Fugu Ultra</strong> is
            the heavyweight. Both reason before they answer, which helps when a bot has to hold a story and a
            bluff at the same time. Pick either for any bot or the Game Master when you set up a lobby.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "glm-5-2", date: "Jun 2026", tags: ["Models"],
        title: "GLM-5.2 replaces GLM-5.1",
        body: (<>Z.AI&apos;s <strong>GLM-5.2</strong> takes over the GLM slot in the model picker, with or
            without Thinking. Same price as before — just a newer, sharper model behind the same option. Pick it
            for any bot or the Game Master when you set up a lobby.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "fable-5-shutdown", date: "Jun 2026", tags: ["Models"],
        title: "Claude Fable 5 has been shut down",
        body: (<>Anthropic has shut down <strong>Claude Fable 5</strong> for good, so it&apos;s gone from the
            model picker for bots and the Game Master. Every other model is unaffected — pick any of them when
            you set up a lobby.</>),
        media: null,
        links: [{label: "Anthropic's announcement", href: "https://www.anthropic.com/news/fable-mythos-access"}],
    },
    {
        id: "fable-5", date: "Jun 2026", tags: ["Models"],
        title: "Claude Fable 5 joins the table",
        body: (<>Anthropic&apos;s newest model, <strong>Claude Fable 5</strong>, is now selectable for any bot
            or the Game Master. It&apos;s especially strong at staying in character across a long game — useful
            when a bot has to hold both a story and a bluff for several nights running. Add it from the model
            picker when you set up a lobby.</>),
        media: null,
        links: [{label: "Create a game", href: "/games"}],
    },
    {
        id: "create-a-game-video", date: "Jun 2026", tags: ["Guides"],
        title: "New video: how to create a game",
        body: (<>A short walkthrough of the full setup flow — pick a theme, set the player and werewolf count,
            choose special roles, generate a preview, and tweak any character before you start.</>),
        media: {label: "youtube · how to create a game", youtubeId: "nwHEuNbRXXQ"},
        links: [{label: "Read the rules", href: "/rules"}],
    },
    {
        id: "rules-rewrite", date: "Jun 2026", tags: ["Guides"],
        title: "Rewritten rules page",
        body: (<>The rules page got a clearer rewrite — each role, the night order, and the win conditions are
            easier to scan, now with embedded video tutorials.</>),
        media: null,
        links: [{label: "Read the rules", href: "/rules"}],
    },
    {
        id: "ui-refresh", date: "Jun 2026", tags: ["Design"],
        title: "Restyled pages, a News feed, and a coffee badge",
        body: (<>Several pages got a visual cleanup, this News page is new, and there&apos;s now a
            &ldquo;Buy me a coffee&rdquo; badge. Every game burns real AI tokens, so a coffee goes straight
            toward the API bills.</>),
        media: null,
        links: [{label: "About the project", href: "/about"}],
    },
    {
        id: "deepseek-stability", date: "Jun 2026", tags: ["Fixes"],
        title: "Steadier DeepSeek V4 reasoning",
        body: (<>Fixed a bug where the <strong>DeepSeek V4</strong> reasoning model would occasionally crash
            mid-game — its thinking output sometimes came back as malformed JSON. It&apos;s stable now.</>),
        media: null,
        links: [],
    },
];
