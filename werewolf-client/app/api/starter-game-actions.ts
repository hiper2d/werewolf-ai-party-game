'use server'

import {db} from "@/firebase/server";
import {firestore} from "firebase-admin";
import {after} from "next/server";
import {auth, signIn} from "@/auth";
import {findGuest, readGuestCookie, resolveGuestForRequest} from "@/app/api/guest-accounts";
import {GUEST_FULL_TODAY_MESSAGE, GUEST_PROVIDER_ID, GUEST_STORY_LIMIT, GUEST_STORY_LIMIT_MESSAGE, guestWallReached, isGuestEmail, isGuestRefusal} from "@/app/utils/guest";
import {guestGlobalSpendVerdict} from "@/app/utils/spending-utils";
import {readGuestDailySpend} from "@/app/api/spend-ledgers";
import {
    AVATAR_GM_KEY,
    AVATAR_VARIANTS_COLLECTION,
    avatarVariantKey,
    isAvatarSheetKey,
    SCENE_NIGHT_KEY,
    SCENE_WELCOME_KEY,
    AvatarVariantEntry,
    Bot,
    Game,
    GAME_MASTER,
    GAME_ROLES,
    GAME_STATES,
    GameMessage,
    MessageType,
    RECIPIENT_ALL,
    USER_TIERS,
} from "@/app/api/game-models";
import {
    dealStarterModels,
    dealStarterRoles,
    isStarterTemplateVisible,
    pickStarterGameMaster,
    pickStarterPortraitRound,
    renameHumanAvatarKey,
    starterGamesByStory,
    withStarterPlayerName,
    STARTER_GAMES_COLLECTION,
    STARTER_LOCALES_COLLECTION,
    StarterCard,
    starterCardLanguages,
    StarterLocale,
    starterTextFor,
    starterAvatarDocId,
    starterSceneDocId,
    starterPictureDocId,
    pickStarterPicture,
    starterPictureFor,
    starterSizeFor,
    starterSizes,
    starterTable,
    StarterTemplate,
} from "@/app/utils/starter-games";
import {getStarterGameMasterModels, getStarterModels} from "@/app/ai/model-limit-utils";
import {getUserTierAndApiKeys} from "@/app/utils/tier-utils";
import {assertFreeSpendWithinLimit, getUserBalance} from "@/app/api/user-actions";
import {getFreeTierLimits} from "@/app/api/limits-actions";
import {insufficientBalanceMessage, isFreeSpendLimitError, isInsufficientBalanceError} from "@/app/api/errors";
import {duplicateNameErrors, sanitizePlayerName, validatePlayerName} from "@/app/utils/name-utils";
import {clampUserText, INPUT_LIMITS} from "@/app/utils/input-limits";
import {screenHumanInput} from "@/app/api/jev-screen";
import {buildBotTurnTail} from "@/app/utils/bot-utils";
import {format} from "@/app/ai/prompts/utils";
import {GM_COMMAND_INTRODUCE_YOURSELF} from "@/app/ai/prompts/gm-commands";
import {messageDocId, serializeMessageForFirestore} from "@/app/api/message-serialization";
import {commitChunked, PendingWrite} from "@/app/utils/avatar-generation";
import {recordFeatureEvent} from "@/app/api/feature-events";
import {isGameLanguage, normalizeGameLanguage} from "@/app/ai/game-language";
import {DEFAULT_GAME_MODE} from "@/app/api/game-models";
import {logger} from "@/app/utils/logger";

/** `existing`: the game the player already has from this story was opened, nothing was created. */
export type StarterGameResult = { ok: true; gameId: string; existing?: true } | { ok: false; error: string };

/**
 * What the Play button sends for a visitor with no session: the device id in localStorage
 * and the browser's signals, read at the click. Used only when a guest is made (the device
 * check); ignored for a signed-in player, whose device DeviceProvider registers.
 */
type StarterBrowser = { deviceId?: string; signals?: unknown };

const GAME_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function loadVisibleTemplates(): Promise<StarterTemplate[]> {
    if (!db) throw new Error('Firestore is not initialized');
    // A handful of documents: read them all and filter here (drafts show outside production).
    const snapshot = await db.collection(STARTER_GAMES_COLLECTION).get();
    return snapshot.docs
        .map(doc => ({...(doc.data() as Omit<StarterTemplate, 'id'>), id: doc.id}))
        .filter(template => isStarterTemplateVisible(template.status, IS_PRODUCTION))
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/**
 * Who is looking: the signed-in account, the guest of this session, or the guest this
 * browser's cookie names when its session has expired. Undefined for a first-time visitor.
 */
async function viewerEmail(): Promise<string | undefined> {
    const email = (await auth())?.user?.email;
    if (email) return email;
    return (await findGuest(await readGuestCookie()))?.email;
}

/**
 * The cards on the start screen: the live templates, in order, with what this viewer can do
 * on each. A story is on a player's list once: its card opens the game they have from it,
 * whatever its state, and deals a new one only when they have none (an account frees a
 * story by deleting its game; a guest's card asks for a sign-in once the game reached day 2).
 */
export async function listStarterGames(): Promise<StarterCard[]> {
    const templates = await loadVisibleTemplates();
    // Best effort: a failed read just offers a new game.
    let ownGames: Record<string, {id: string; currentDay?: number; gameState?: string; starterPicture?: number}> = {};
    let isGuest = false;
    try {
        const email = await viewerEmail();
        if (email && db && templates.length > 0) {
            const games = (await db.collection('games').where('ownerEmail', '==', email).select('starterTemplateId', 'gameState', 'createdAt', 'currentDay', 'starterPicture').get())
                .docs.map(doc => ({id: doc.id, ...(doc.data() as {starterTemplateId?: string; gameState?: string; createdAt?: number; currentDay?: number; starterPicture?: number})}));
            isGuest = isGuestEmail(email);
            ownGames = starterGamesByStory(games);
        }
    } catch { /* offer a new game */ }
    // A guest may start GUEST_STORY_LIMIT of the stories: once that many are on their list,
    // the other cards ask for a sign-in.
    const guestFull = isGuest && Object.keys(ownGames).length >= GUEST_STORY_LIMIT;
    return templates.map(t => {
        const ownGame = ownGames[t.id];
        const tables = starterSizes(t.bots.length).map(players => ({players, ...starterTable(players, t)}));
        return {
            id: t.id,
            ...(ownGame ? {resumeGameId: ownGame.id} : {}),
            ...(ownGame && isGuest && guestWallReached(ownGame) ? {walled: true} : {}),
            ...(ownGame && !isGuest && ownGame.gameState === 'GAME_OVER' ? {finished: true} : {}),
            ...(t.status === 'live' ? {} : {draft: true}),
            title: t.title,
            hook: t.hook,
            pictureVersion: t.picturesAt ?? t.avatarsVersion,
            picture: ownGame ? (ownGame.starterPicture ?? 0) : (pickStarterPicture(t.storyPictures, Math.random, t.storyPicturesWithStyle) ?? 0),
            ...(guestFull && !ownGame ? {locked: true} : {}),
            playerCount: tables[0].players,
            tables,
            language: t.language,
            languages: starterCardLanguages(t),
        };
    });
}

/**
 * Creates a game from a starter template for the signed-in player and returns its id — or
 * the id of the game they already have from that template (one per story).
 *
 * No model and no image is called: the cast, the opening story, the introductions and the
 * portraits are copied from the template, and the game opens in day 1's discussion. What is
 * decided here, per game: the bots' roles (the human is always a villager) and their models
 * (one each from the cheapest group).
 *
 * Returns a result union instead of throwing: production masks the message of an error
 * thrown from a server action (see previewGameAction).
 */
export async function createStarterGame(templateId: string, playerName: string, options: { language?: string; players?: number; browser?: StarterBrowser; picture?: number } = {}): Promise<StarterGameResult> {
    try {
        return { ok: true, ...(await createStarterGameImpl(templateId, playerName, options.language, options.browser, options.players, options.picture)) };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const playerWall = isInsufficientBalanceError(message) || isFreeSpendLimitError(message) || isGuestRefusal(message);
        logger[playerWall ? 'warn' : 'error'](`Starter game ${playerWall ? 'refused' : 'failed'}: ${message}`, {
            function: 'createStarterGame',
            templateId,
            error: message,
            details: error instanceof Error ? error.stack : undefined,
        });
        return { ok: false, error: message };
    } finally {
        try {
            await logger.flush();
        } catch { /* logging must never fail the action */ }
    }
}

/**
 * Who the game is for. A visitor with no session becomes a guest here (app/utils/guest.ts):
 * the account is found by the browser's cookie or minted, and the session is started in the
 * same request, so one click on a story card is the whole sign-up.
 */
/** Throws `GUEST_FULL_TODAY_MESSAGE` when all guests together have spent the day's budget. */
async function assertGuestGamesOpenToday(): Promise<void> {
    const verdict = guestGlobalSpendVerdict(await readGuestDailySpend(), await getFreeTierLimits());
    if (verdict && !verdict.allowed) {
        throw new Error(GUEST_FULL_TODAY_MESSAGE);
    }
}

async function resolveStarterOwner(browser?: StarterBrowser): Promise<string> {
    const email = (await auth())?.user?.email;
    if (email) {
        return email;
    }
    // Before a guest is minted: on a day the shared guest budget is spent, a visitor is
    // told to come back, and no account is made for a game that cannot start.
    await assertGuestGamesOpenToday();
    const guest = await resolveGuestForRequest(browser);
    await signIn(GUEST_PROVIDER_ID, { guestId: guest.id, redirect: false });
    return guest.email;
}

async function createStarterGameImpl(templateId: string, playerName: string, requestedLanguage?: string, browser?: StarterBrowser, requestedPlayers?: number, requestedPicture?: number): Promise<{gameId: string; existing?: true}> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    // The template id reaches a document path: accept only the shape the snapshot script writes.
    if (typeof templateId !== 'string' || !/^[a-z0-9-]{1,40}$/.test(templateId)) {
        throw new Error('Unknown starter game.');
    }
    const templateRef = db.collection(STARTER_GAMES_COLLECTION).doc(templateId);
    const templateDoc = await templateRef.get();
    const template = templateDoc.exists ? {...(templateDoc.data() as Omit<StarterTemplate, 'id'>), id: templateDoc.id} : null;
    if (!template || !isStarterTemplateVisible(template.status, IS_PRODUCTION)) {
        throw new Error('Unknown starter game.');
    }

    // Resolved only once the template is known to exist, so a bad request mints no guest.
    const ownerEmail = await resolveStarterOwner(browser);
    const isGuest = isGuestEmail(ownerEmail);

    // A story is on a player's list ONCE. Pressing its card again (or a card restored by the
    // Back button, which still says "Create") opens the game they have from it, whatever
    // its state. An account deals the story again after deleting that game; a guest never.
    const own = await db.collection('games').where('ownerEmail', '==', ownerEmail).select('starterTemplateId', 'createdAt').get();
    const played = starterGamesByStory(own.docs.map(doc => ({id: doc.id, ...(doc.data() as {starterTemplateId?: string; createdAt?: number})})));
    const existing = played[templateId];
    if (existing) {
        return {gameId: existing.id, existing: true};
    }
    if (isGuest) {
        // Any GUEST_STORY_LIMIT of the stories, not all of them.
        if (Object.keys(played).length >= GUEST_STORY_LIMIT) {
            throw new Error(GUEST_STORY_LIMIT_MESSAGE);
        }
        // A returning guest starting another story (or one refused on an earlier, full day).
        await assertGuestGamesOpenToday();
    }

    // The player's name: the only text typed for a starter game.
    const typedName = clampUserText(playerName, INPUT_LIMITS.playerName);
    const nameError = validatePlayerName(typedName);
    if (nameError) {
        throw new Error(nameError);
    }
    const humanPlayerName = sanitizePlayerName(typedName);
    // The table: the size asked for (a guest: always the smallest) takes the first
    // characters of the template, and the hidden roles follow the size (STARTER_SIZES).
    const players = starterSizeFor(requestedPlayers, template.bots.length, isGuest);
    const cast = template.bots.slice(0, players - 1);
    const table = starterTable(players, template);
    const duplicates = Object.values(duplicateNameErrors(humanPlayerName, cast.map(b => b.name)));
    if (duplicates.length > 0) {
        throw new Error(`That name is taken by a character in this story. Pick another one.`);
    }

    // The same walls a game made with the form meets, before anything is written.
    const { tier, apiKeys } = await getUserTierAndApiKeys(ownerEmail);
    if (tier === USER_TIERS.PAID) {
        if (await getUserBalance(ownerEmail) <= 0) {
            throw new Error(insufficientBalanceMessage('a new game'));
        }
    } else {
        const limits = await getFreeTierLimits();
        const startOfTodayUTC = new Date();
        startOfTodayUTC.setUTCHours(0, 0, 0, 0);
        const todaysGames = await db.collection('games')
            .where('ownerEmail', '==', ownerEmail)
            .where('createdAt', '>=', startOfTodayUTC.getTime())
            .get();
        if (todaysGames.size >= limits.gamesPerDay) {
            throw new Error(
                `Free tier limit reached: you can create up to ${limits.gamesPerDay} games per day. Please try again tomorrow or add funds on your profile page.`
            );
        }
        await assertFreeSpendWithinLimit(ownerEmail);
    }

    // Asked now, read just before the first write: the two judges take a second or more
    // between them, and the template's pictures are read in that time. The no-op catch
    // keeps a failure from surfacing as an unhandled rejection if something below throws
    // first; the await further down still sees it.
    const screening = screenHumanInput({
        source: 'preview',
        text: `Player name: ${humanPlayerName}`,
        userEmail: ownerEmail,
        apiKeys,
    });
    screening.catch(() => undefined);

    // Dealt per game: roles and models. The template fixes neither.
    const botRoles = dealStarterRoles(cast.length, table.werewolfCount, table.specialRoles);
    const botModels = dealStarterModels(cast.length, getStarterModels());
    const gameMasterAiType = pickStarterGameMaster(template.gameMasterAiType, getStarterGameMasterModels());

    // The language the player picked next to the name. A story is played in another
    // language only from a complete, current translation (StarterLocale); otherwise the
    // game is in the template's own language. The code is checked against the fixed list
    // before it reaches a document path.
    let locale: StarterLocale | undefined;
    if (isGameLanguage(requestedLanguage) && requestedLanguage !== template.language && template.languages?.includes(requestedLanguage)) {
        locale = (await templateRef.collection(STARTER_LOCALES_COLLECTION).doc(requestedLanguage).get()).data() as StarterLocale | undefined;
    }
    const text = starterTextFor(template, requestedLanguage, locale);
    if (isGameLanguage(requestedLanguage) && text.language !== requestedLanguage) {
        logger.warn(`Starter game ${templateId}: no usable ${requestedLanguage} translation, dealt in ${text.language}`, {templateId, language: requestedLanguage});
    }

    const withName = (value: string) => withStarterPlayerName(value, template.humanPlaceholder, humanPlayerName);

    const bots: Bot[] = cast.map((bot, index) => ({
        name: bot.name,
        story: withName(text.bots[index].story),
        role: botRoles[index],
        isAlive: true,
        aiType: botModels[index],
        gender: bot.gender,
        voice: bot.voice,
        ...(bot.voiceStyle ? {voiceStyle: bot.voiceStyle} : {}),
        playStyle: bot.playStyle,
        ...(bot.visualDescription?.trim() ? {visualDescription: bot.visualDescription.trim()} : {}),
    }));

    // The day picture is the one the card showed, when it showed one of this template's.
    const dayPicture = starterPictureFor(requestedPicture, template);

    const timestamp = Date.now();
    const expireAt = firestore.Timestamp.fromMillis(timestamp + GAME_TTL_MS);
    const gameId = `${templateId}-${timestamp}`;
    const gameRef = db.collection('games').doc(gameId);

    // One of the template's portrait sets, at random, for the whole cast (one draw round =
    // one drawing style). The other sets stay on each character card as alternatives.
    const portraitRound = pickStarterPortraitRound(template.avatarVariants, Math.random, template.styleSets);
    // A styled round brings its own art direction (the GM's live illustrations follow it)
    // and its own scene pair.
    const styleSet = portraitRound === undefined ? undefined : template.styleSets?.[String(portraitRound)];
    const artStyle = styleSet?.artStyle ?? template.artStyle;
    // Characters of the template who are not at this table bring no pictures.
    const absent = new Set(template.bots.slice(cast.length).map(bot => bot.name));
    const shownVariants: Record<string, AvatarVariantEntry> = {};
    for (const [key, entry] of Object.entries(template.avatarVariants ?? {})) {
        if (absent.has(key)) continue;
        shownVariants[key] = portraitRound === undefined ? entry : {...entry, sel: portraitRound};
    }

    // The introductions are already in the chat, so every bot has spoken once today.
    const dayActivityCounter: Record<string, number> = {};
    for (const bot of bots) dayActivityCounter[bot.name] = 1;

    // The opening story, then per bot the GM's "introduce yourself" command and the intro.
    const messageCount = 1 + bots.length * 2;

    // Mirrors the document createGame writes (app/api/game-actions.ts): a starter game is an
    // ordinary game from here on. Differences: it starts past WELCOME, its portraits are
    // already there, and it carries starterTemplateId + helperMode.
    const game: Omit<Game, 'id'> & { expireAt: firestore.Timestamp } = {
        description: template.description,
        theme: template.theme,
        ...(artStyle ? {artStyle} : {}),
        werewolfCount: table.werewolfCount,
        specialRoles: table.specialRoles,
        longReplies: template.longReplies ?? false,
        gameMode: template.gameMode ?? DEFAULT_GAME_MODE,
        language: normalizeGameLanguage(text.language),
        gameMasterAiType,
        ...(template.voiceProvider ? {voiceProvider: template.voiceProvider} : {}),
        gameMasterVoice: template.gameMasterVoice,
        ...(template.gameMasterVoiceStyle ? {gameMasterVoiceStyle: template.gameMasterVoiceStyle} : {}),
        story: withName(text.story),
        bots,
        humanPlayerName,
        humanPlayerRole: GAME_ROLES.VILLAGER,
        humanPlayerIsAlive: true,
        currentDay: 1,
        gameState: GAME_STATES.DAY_DISCUSSION,
        gameStateParamQueue: [],
        gameStateProcessQueue: [],
        messageCounter: messageCount,
        dayActivityCounter,
        ownerEmail,
        createdAt: timestamp,
        expireAt,
        createdWithTier: tier,
        starterTemplateId: templateId,
        ...(template.storyPictures ? {starterPicture: dayPicture ?? 0} : {}),
        ...(text.clips && Object.keys(text.clips).length > 0 ? {starterClips: text.clips} : {}),
        helperMode: true,
        avatarsStatus: 'ready',
        avatarsVersion: template.avatarsVersion,
        avatarVariants: renameHumanAvatarKey(shownVariants, template.humanPlaceholder, humanPlayerName),
        avatarVersions: renameHumanAvatarKey(Object.fromEntries(Object.entries(template.avatarVersions ?? {}).filter(([key]) => !absent.has(key))), template.humanPlaceholder, humanPlayerName),
        totalGameCost: 0,
        gameMasterTokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUSD: 0 },
    };

    // Images. Only what the first screen shows is copied before the player gets the game:
    // one portrait per character (the picked round's) and the scene pair, about a dozen
    // small docs. The other candidates and the kept sheets (several MB: what the character
    // card's "other portrait" arrows and the reframe tool read) follow in the background,
    // after the response. Copying everything up front made Play take twelve seconds.
    const avatarsCol = templateRef.collection('avatars');
    const candidatesCol = templateRef.collection(AVATAR_VARIANTS_COLLECTION);
    const portraitKeys = [...new Set([...Object.keys(template.avatarVariants ?? {}), ...cast.map(b => b.name), template.humanPlaceholder, AVATAR_GM_KEY])].filter(key => !absent.has(key));
    const sceneKeys = [SCENE_WELCOME_KEY, SCENE_NIGHT_KEY];
    const readImages = async (refs: firestore.DocumentReference[]) =>
        refs.length === 0 ? [] : (await db!.getAll(...refs)).map(snap => (snap.data()?.data ? snap.data()! : undefined));

    // A template with story pictures deals ONE day picture and ONE night picture (two
    // separate sets) as the game's welcome and night scene, whatever the portrait style.
    const storyPictures: Record<string, number | undefined> = {
        [SCENE_WELCOME_KEY]: dayPicture,
        [SCENE_NIGHT_KEY]: pickStarterPicture(template.storyNights, Math.random, template.storyPicturesWithStyle),
    };
    // First choice: the picked round's candidate and the story picture (else the picked
    // style's scenes).
    const firstChoice = await readImages([
        ...portraitKeys.map(key => portraitRound !== undefined && template.avatarVariants?.[key]
            ? candidatesCol.doc(avatarVariantKey(key, portraitRound))
            : avatarsCol.doc(key)),
        ...sceneKeys.map(key => storyPictures[key] !== undefined
            ? avatarsCol.doc(starterPictureDocId(key, storyPictures[key]!))
            : styleSet ? avatarsCol.doc(starterSceneDocId(key, portraitRound!)) : avatarsCol.doc(key)),
    ]);
    // Fallback for anything missing: what the template itself shows under the plain key.
    const allKeys = [...portraitKeys, ...sceneKeys];
    const missing = allKeys.filter((_, index) => !firstChoice[index]);
    const fallback = new Map((await readImages(missing.map(key => avatarsCol.doc(key)))).map((data, index) => [missing[index], data]));

    const writes: PendingWrite[] = [];
    allKeys.forEach((key, index) => {
        const image = firstChoice[index] ?? fallback.get(key);
        if (!image) return; // no such picture in the template: the UI falls back to the preset sketch
        const targetId = starterAvatarDocId(key, template.humanPlaceholder, humanPlayerName);
        writes.push({ref: gameRef.collection('avatars').doc(targetId), data: {data: image.data, mime: image.mime || 'image/jpeg', createdAt: timestamp}});
    });

    const copyRemainingImages = async () => {
        const [candidateDocs, shownDocs] = await Promise.all([candidatesCol.get(), avatarsCol.get()]);
        const rest: PendingWrite[] = [];
        for (const doc of candidateDocs.docs) {
            if ([...absent].some(name => doc.id.startsWith(`${name}__`) || doc.id === name)) continue;
            const targetId = starterAvatarDocId(doc.id, template.humanPlaceholder, humanPlayerName);
            rest.push({ref: gameRef.collection(AVATAR_VARIANTS_COLLECTION).doc(targetId), data: doc.data()});
        }
        for (const doc of shownDocs.docs) {
            if (isAvatarSheetKey(doc.id)) rest.push({ref: gameRef.collection('avatars').doc(doc.id), data: doc.data()});
        }
        await commitChunked(rest);
    };

    // Messages get consecutive ids and strictly increasing timestamps (the chat sorts on them).
    const messages: GameMessage[] = [{
        id: null,
        recipientName: RECIPIENT_ALL,
        authorName: GAME_MASTER,
        msg: { story: game.story },
        messageType: MessageType.GAME_STORY,
        day: 1,
        timestamp: null,
        cost: 0,
    }];
    const gameForTails = {...game, id: gameId} as Game;
    for (let index = 0; index < bots.length; index++) {
        const bot = bots[index];
        messages.push({
            id: null,
            recipientName: bot.name,
            authorName: GAME_MASTER,
            msg: format(GM_COMMAND_INTRODUCE_YOURSELF, { bot_name: bot.name }),
            messageType: MessageType.GM_COMMAND,
            day: 1,
            timestamp: null,
            // Built for THIS game (its roles, its human's name), as the live welcome turn
            // would have: the bot's next call replays it as the end of this command's block.
            turnTail: buildBotTurnTail(bot, gameForTails, 'table'),
        });
        messages.push({
            id: null,
            recipientName: RECIPIENT_ALL,
            authorName: bot.name,
            // The introduction's text only. The source bot's private thinking is not copied:
            // it was written under another role deal.
            msg: { reply: withName(text.bots[index].intro), thinking: "" },
            messageType: MessageType.BOT_WELCOME,
            day: 1,
            timestamp: null,
            cost: 0,
        });
    }

    const screen = await screening;
    if (screen.blocked) {
        throw new Error(screen.message);
    }

    // The pictures and the messages go out side by side, the game doc alone and last: a
    // game that exists is a game that is complete.
    const batch = db.batch();
    messages.forEach((message, index) => {
        const counter = index + 1;
        const ref = gameRef.collection('messages').doc(messageDocId(counter, message.authorName, message.recipientName));
        batch.set(ref, {
            ...serializeMessageForFirestore(message),
            timestamp: timestamp + index,
            expireAt,
        });
    });
    const half = Math.ceil(writes.length / 2);
    await Promise.all([commitChunked(writes.slice(0, half)), commitChunked(writes.slice(half)), batch.commit()]);
    await gameRef.set(game);

    logger.info(`Starter game created: ${gameId}`, { templateId, owner: ownerEmail, language: game.language });

    await recordFeatureEvent({
        userId: ownerEmail,
        feature: 'starter_game_created',
        gameId,
        detail: {
            templateId,
            ...(styleSet ? {style: styleSet.label} : {}),
            tier,
            players: bots.length + 1,
            language: game.language ?? 'en',
            gameMaster: gameMasterAiType,
        },
    });

    // The rest of the images, off the request. Outside a request scope (scripts, tests)
    // there is no `after`: copy inline.
    const copyLogged = () => copyRemainingImages().catch(error =>
        logger.error(`Starter game ${gameId}: copying the remaining portraits failed`, {templateId, error: error?.message}));
    try {
        after(copyLogged);
    } catch {
        await copyLogged();
    }

    return {gameId};
}
