/**
 * The English source of the INTERFACE text that is shown in the player's language: the
 * new-game form with its preview, the role cards and the rules page (since 2026-12-24).
 * The rest of the site (menus, lobby, profile, errors) is English only, by decision.
 *
 * Works like the Game Master's fixed lines (app/ai/game-text): a key is the translation
 * unit, app/i18n/locales/<code>.json holds the translations with the hash of the English
 * line each was made from, app/i18n/locales.test.ts fails on a missing or stale one, and
 * `scripts/translate-game-text.ts --set ui` fills them. Read through `useUiText`.
 *
 * The role rules, play styles and voice sets are read from where they live, so each has one
 * source. Client-safe. Never import the locale files statically into a component: all
 * thirteen would land in its bundle (use-ui-text.ts loads the one it needs).
 */
import {PLAY_STYLE_CONFIGS} from '@/app/api/game-models';
import {VOICE_PROVIDER_DESCRIPTIONS} from '@/app/ai/voice-config';
import {ROLE_DETAILS} from '@/app/rules/role-details';

const role = (name: string) => ROLE_DETAILS.find(detail => detail.name === name)!;
const style = (id: string) => PLAY_STYLE_CONFIGS[id];

const ROLE_TEXT = {
    // Name, when it acts, rules: the role card and the rules page.
    role_werewolf_name: role('Werewolf').name,
    role_werewolf_order: role('Werewolf').nightOrder!,
    role_werewolf_body: role('Werewolf').body,
    role_maniac_name: role('Maniac').name,
    role_maniac_order: role('Maniac').nightOrder!,
    role_maniac_body: role('Maniac').body,
    role_doctor_name: role('Doctor').name,
    role_doctor_order: role('Doctor').nightOrder!,
    role_doctor_body: role('Doctor').body,
    role_doctor_ability: role('Doctor').oneTimeAbility!,
    role_detective_name: role('Detective').name,
    role_detective_order: role('Detective').nightOrder!,
    role_detective_body: role('Detective').body,
    role_detective_ability: role('Detective').oneTimeAbility!,
    role_villager_name: role('Villager').name,
    role_villager_body: role('Villager').body,
    role_ability_label: 'One-time ability:',
    // Whole lines per role: articles and cases differ by language.
    card_own_werewolf: 'You are the Werewolf',
    card_own_maniac: 'You are the Maniac',
    card_own_doctor: 'You are the Doctor',
    card_own_detective: 'You are the Detective',
    card_own_villager: 'You are the Villager',
    card_your_role: 'YOUR ROLE',
    card_wins_werewolves: 'Wins with the werewolves',
    card_wins_village: 'Wins with the village',
    card_got_it: 'Got it',
    card_close: 'Close',
    card_begin: 'Begin',
    card_opening: 'Opening…',
    card_setting_table: 'Setting the table…',
    // The three ready-made tables (STARTER_TABLES in app/utils/starter-games.ts).
    card_table_8: '8 at the table. Among them: 2 werewolves, a doctor and a detective.',
    card_table_10: '10 at the table. Among them: 3 werewolves, a doctor and a detective.',
    card_table_12: '12 at the table. Among them: 3 werewolves, a doctor, a detective and a maniac.',
} as const;

const STYLE_TEXT = {
    style_aggressive_provoker_name: style('aggressive_provoker').name,
    style_aggressive_provoker_desc: style('aggressive_provoker').uiDescription,
    style_protective_team_player_name: style('protective_team_player').name,
    style_protective_team_player_desc: style('protective_team_player').uiDescription,
    style_trickster_name: style('trickster').name,
    style_trickster_desc: style('trickster').uiDescription,
    style_rule_breaker_name: style('rule_breaker').name,
    style_rule_breaker_desc: style('rule_breaker').uiDescription,
    style_modest_mouse_name: style('modest_mouse').name,
    style_modest_mouse_desc: style('modest_mouse').uiDescription,
    style_normal_name: style('normal').name,
    style_normal_desc: style('normal').uiDescription,
} as const;

const FORM_TEXT = {
    form_title: 'Create New Game',
    form_players: '{count} players',
    form_wolves: '{count} wolves',
    form_special_one: '{count} special role',
    form_special_many: '{count} special roles',
    form_generate: 'Generate Preview',
    form_regenerate_preview: 'Regenerate Preview',
    form_generating: 'Generating…',
    form_setting: 'Setting',
    form_your_name: 'Your name',
    form_game_title: 'Game title',
    form_theme_placeholder: 'Theme or setting',
    form_theme_empty: 'Theme cannot be empty',
    form_instructions: 'Instructions for the Game Master',
    form_optional: 'optional',
    form_instructions_placeholder: 'A single family with old grudges. A horror twist. All characters female…',
    form_language: 'Language',
    form_language_info: 'The language the whole game is played in: the story, every character, the Game Master and the bots. Names stay as written. Fixed once the preview is generated — regenerate to switch. Smaller, faster models hold a language less reliably over long passages.',
    form_language_stale: 'This preview is in: {language}. Regenerate it to switch the game.',
    form_art_style: 'Art style',
    form_art_style_note: 'optional · sets how portraits and scenes are drawn',
    form_art_style_placeholder: '90s anime cel animation, muted watercolor, gritty noir comic…',
    form_table: 'The table',
    form_players_label: 'Players',
    form_werewolves_label: 'Werewolves',
    form_werewolves_info: 'For a balanced game, werewolves should be about 20–30% of all players.',
    form_werewolves_option: '{count} werewolves',
    form_your_role: 'Your role',
    form_random: 'Random',
    form_special_roles: 'Special roles',
    form_click_to_toggle: 'Click to toggle',
    form_doctor_info: 'Each night, protects one player from werewolf attacks. Cannot protect the same player two nights in a row. Has a one-time ability to kill instead of protect.',
    form_detective_info: 'Each night, investigates one player to learn if they are evil (werewolf or maniac) or innocent. Cannot investigate the same player twice. Has a one-time ability to kill a player instead of investigating.',
    form_maniac_info: 'Each night, abducts one player — blocking all their actions and any actions targeting them. Abductions are secret. If the maniac dies at night, the abducted victim dies too. Aligned with villagers.',
    form_bots: 'The bots',
    form_models_label: 'Models bots are drawn from',
    form_models_placeholder: 'Select AI models for bots...',
    form_models_empty: 'At least one AI model must be selected',
    form_models_selected: '{count} models selected',
    form_gm_model: 'Game Master model',
    form_bot_mode: 'Bot mode',
    form_mode_roleplay: 'Role-play',
    form_mode_plain: 'Plain',
    form_bot_mode_info: 'Role-play: bots are their characters — stories, grudges and motives drive whom they trust and vote for, alongside game evidence. Plain: the character is a facade over a strategist; only votes, claims and contradictions may drive suspicion.',
    form_voices: 'Voices',
    form_voices_info: 'The voice set every character is cast from.',
    form_voices_openai: VOICE_PROVIDER_DESCRIPTIONS.openai,
    form_voices_google: VOICE_PROVIDER_DESCRIPTIONS.google,
    form_voices_info_fixed: 'Fixed for the game once the preview is generated — regenerate to switch. Individual voices and styles stay editable on each character card in the game.',
    form_reply_length: 'Reply length',
    form_short: 'Short',
    form_long: 'Long',
    form_reply_length_info: 'Short: bots keep day-discussion replies to one or two sentences. Long: bots write longer, more detailed replies — more to read, more flavor.',

    // While the preview is made
    gen_casting: 'Casting the lobby',
    gen_casting_note: 'The Game Master is choosing who sits at the table.',
    gen_sheets: 'Writing character sheets',
    gen_sheets_note: "You can keep editing what's already in.",
    gen_batch: 'batch {current} of {total} · {written} of {cast} done',
    gen_step_story: 'Story & cast',
    gen_step_sheets: 'Character sheets · 4 at a time',
    gen_step_illustrations: 'Illustrations · on request',

    // The preview
    pre_title: 'Preview',
    pre_meta: 'story · {count} characters · ready to start',
    pre_saved: 'saved as a draft in your game list',
    pre_saving: 'saving the draft…',
    pre_not_saved: 'draft not saved',
    pre_regenerate: 'Regenerate',
    pre_create: 'Create Game',
    pre_processing: 'Processing…',
    pre_opening_story: 'Opening story',
    pre_stop_speaking: 'Stop speaking',
    pre_play_story: 'Play game story',
    pre_game_master: 'Game Master',
    pre_provider_voice: '{provider} voice',
    pre_model: 'Model',
    pre_voice: 'Voice',
    pre_voice_style: 'Voice style',
    pre_gm_voice_placeholder: 'e.g., grave storyteller, low and unhurried',
    pre_male: 'male',
    pre_female: 'female',
    pre_friends: 'Play with friends',
    pre_friends_optional: 'Optional. Friends with an account take places in the cast before the game starts.',
    pre_friends_send: 'Send the link. A friend who opens it takes a free place in the cast and writes their own character.',
    pre_friends_joined_one: '{count} friend has joined. They get their seats when you create the game.',
    pre_friends_joined_many: '{count} friends have joined. They get their seats when you create the game.',
    pre_invite: 'Invite friends',
    pre_making_link: 'Making the link…',
    pre_invite_link: 'Invite link',
    pre_copy_link: 'Copy link',
    pre_copied: 'Copied',
    pre_new_link: 'New link',
    pre_new_link_note: 'The old link stops working. Friends who already joined keep their places.',

    // The cast
    cast_title: 'Cast',
    cast_bots_and_you: '{count} bots + you',
    cast_bots_friends_one: '{bots} bots + {friends} friend + you',
    cast_bots_friends_many: '{bots} bots + {friends} friends + you',
    cast_hint: 'Click a row to edit its story and voice',
    cast_unnamed: 'Unnamed',
    cast_player: 'PLAYER',
    cast_friend_note: 'A friend plays this character and writes its name, story and voice. The model and play style apply only if they leave.',
    cast_remove_player: 'Remove player',
    cast_name: 'Name',
    cast_name_placeholder: 'Player name',
    cast_play_style: 'Play style',
    cast_play_style_info: 'How this bot behaves in day discussions and votes.',
    cast_story: 'Story',
    cast_story_placeholder: "Player's story",
    cast_appearance: 'Appearance',
    cast_appearance_placeholder: 'Face, hair, build, clothing — used to draw the portrait',
    cast_voice_placeholder: 'e.g., sly and playful, a smile in the voice',
    cast_play_story: 'Play story',
    cast_invite_as: 'Invite a friend as {name}',
    cast_this_character: 'Invite a friend as this character',
    cast_invite_note: 'Copies a link that invites a friend to play this character',
    cast_link_copied: 'Link copied',
    cast_you: 'YOU · ROLE HIDDEN UNTIL THE GAME STARTS',

    // Illustrations
    art_title: 'Illustrations',
    art_paid: 'PAID',
    art_locked_note: 'On the free tier the game draws its own set when it starts — you just can’t direct it here.',
    art_draw: 'Draw the cast',
    art_upgrade: 'Upgrade',
    art_offer: '{count} portraits and the opening scene, in your art style · about 30s',
    art_redraw: 'Redraw everything',
    art_drawing: 'Drawing the cast…',
    art_portraits_progress: '{count} portraits',
    art_scene_done: 'scene ✓',
    art_scene_queued: 'scene queued',
    art_keep_editing: 'You can keep editing the preview.',
    art_opening_scene: 'Opening scene',
    art_portraits: 'Portraits',
    art_scene_failed: 'The scene didn’t come out — redraw to try again.',
    art_reframe: 'Reframe the portrait: {name}',
    art_note: 'All portraits come from one drawn sheet — click any of them to move its crop frame. Redrawing in the same style keeps the old set, and every character can be switched back on their card.',
    art_changed_both: 'Names and art style changed since these were drawn. Redraw to match — otherwise the game draws a fresh set when it starts.',
    art_changed_names: 'Names changed since these were drawn. Redraw to match — otherwise the game draws a fresh set when it starts.',
    art_changed_style: 'Art style changed since these were drawn. Redraw to match — otherwise the game draws a fresh set when it starts.',
} as const;

const RULES_TEXT = {
    rules_kicker: 'Rules & Tutorials',
    rules_title: 'Learn to play Werewolf',
    rules_lead: 'Watch short video walkthroughs, then dig into the full written rules — everything in one place.',
    rules_language: 'Language',
    rules_tab_rules: 'Rules',
    rules_tab_tutorials: 'Tutorials',
    rules_videos_english: 'The videos are in English.',

    rules_idea: 'The idea',
    rules_idea_1: 'Werewolf is a game of social deduction. The group is secretly split into two teams and plays in alternating Day and Night phases until one team is wiped out. Villagers don\'t know who the wolves are — wolves know everyone.',
    rules_idea_2: 'In this version, your fellow players are AI bots pretending to be humans. Each bot has a secret role, personal goals, and a unique personality — and none of them know which other players are AI. You join the game alongside them and try to survive while uncovering the werewolves hiding among you.',

    rules_teams: 'The two teams',
    rules_village: 'Village',
    rules_village_text: 'The majority. Find and vote out every Werewolf to win.',
    rules_werewolves: 'Werewolves',
    rules_werewolves_text: 'The hidden minority. Survive until you equal the Villagers in number.',

    rules_round: 'How a round works',
    rules_round_lead: 'The game starts with a Day and alternates between Day and Night until one team wins.',
    rules_discussion: 'Day — discussion.',
    rules_discussion_text: 'All alive players debate who the werewolves are. There are no limits on what you can say, and it doesn\'t have to be true — nobody has to believe you either. After a certain number of messages you can call the vote; it also starts automatically when the discussion reaches a message limit.',
    rules_voting: 'Day — voting.',
    rules_voting_text: 'Each alive player votes for exactly one other alive player, in a fixed order — nobody is allowed to skip. The player with the most votes is eliminated and their role is revealed. In case of a tie, the Game Master decides who dies randomly.',
    rules_night: 'Night.',
    rules_night_text: 'Everyone "sleeps," and special roles act in a fixed order: Maniac, then Werewolves, then Doctor, then Detective. When all roles have acted, the Game Master announces who died with a short summary of the night, and the next day begins.',

    rules_winning: 'Winning',
    rules_winning_text: 'The Village wins the moment no Werewolves remain — the villagers, Doctor, Detective, and Maniac all win together. The Werewolves win as soon as they reach parity — when their numbers equal the Villagers\', the village can no longer out-vote them.',

    rules_roles: 'Special roles',
    rules_roles_lead: 'Optional roles add hidden information and twists — turn them on when you create a game. Here is every role and what it can do:',
    rules_werewolf_team: 'Werewolf team',
    rules_village_team: 'Village team',

    rules_styles: 'Play styles',
    rules_styles_lead: 'Each AI bot is assigned a play style that shapes its personality and strategy during the game.',

    rules_friends: 'Playing with friends',
    rules_friends_lead: 'A game can have several people in it. Each friend takes the place of one character, and the rest of the table stays AI. Any signed-in account can host and join, on Free or on Paid.',
    rules_inviting: 'Inviting.',
    rules_inviting_text: 'Before the game exists, press Invite friends on the preview: friends who open the link pick a character and write its name, story and voice. In a running game, open a living bot\'s card and make a link for its place. A link works once, and a friend needs an account to join.',
    rules_host: 'The host runs the table.',
    rules_host_text: 'The player marked with a crown starts the vote and moves the game between phases; the bots answer from the host\'s screen. Everybody else talks, votes and acts at night on their own screen. If the host is away for two minutes, another player can take over as host.',
    rules_different: 'What is different.',
    rules_different_text: 'Everybody can write while the bots are talking, one message every five seconds. Nobody learns another player\'s role. Rewinds and night replays are for solo games only. A player who is eliminated watches the rest of the game; a player who leaves is replaced by a bot.',
    rules_pays: 'Who pays.',
    rules_pays_text: 'A player on Paid pays for the game\'s AI, and everybody on Free plays free: they are marked with a coin as the table\'s sponsor. Several Paid players split the cost equally. When nobody at the table is on Paid, the cost is split equally between everybody, each from their own free play. Click the crown or the coin to see who shares the cost; the host can take a player off the bill.',
    rules_waits: 'When the game waits.',
    rules_waits_text: 'A player who pays and has been away for two minutes, or has run out of balance or free play, pauses the game until they come back, add funds, or the host takes them off the bill.',
    rules_models: 'Models.',
    rules_models_text: 'The game uses the models of the host\'s plan, whoever pays: a game hosted on Free stays on the low-cost models.',

    tut_series: 'In this series',
    tut_count: '{count} videos',
    tut_playing: 'Playing',
    tut_tutorial: 'Tutorial',
    tut_soon: 'Coming soon',
    'tut_create-a-game_title': 'How to Create a Game',
    'tut_create-a-game_desc': 'Set player count, pick the AI opponents, and choose special roles.',
    'tut_full-game_title': 'Watch a Full Day and Night',
    'tut_full-game_desc': 'A real round against 11 AI bots — the day discussion, the vote, and the night phase.',
    'tut_special-roles_title': 'Special Roles, Explained',
    'tut_special-roles_desc': 'Detective, Doctor, and the rest — when they act and how they swing a round.',
} as const;

export const UI_TEXT_EN = {...ROLE_TEXT, ...STYLE_TEXT, ...FORM_TEXT, ...RULES_TEXT};
export type UiTextKey = keyof typeof UI_TEXT_EN;
export const UI_TEXT_KEYS = Object.keys(UI_TEXT_EN) as UiTextKey[];

/** app/i18n/locales/<code>.json */
export interface UiTextLocale {
    language: string;
    lines: Partial<Record<UiTextKey, string>>;
    sources: Partial<Record<UiTextKey, string>>;
}
