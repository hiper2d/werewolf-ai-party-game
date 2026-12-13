import {HELPER_HINTS, HINTS_OFF_HINT, HelperHint} from '@/app/games/[id]/helper-hints';

/**
 * The hints' WORDS in the game's language (app/ai/game-language.ts: the 14 codes of the
 * new-game form). Since 2026-12-13 a hint is shown in the language the game is played in;
 * before that the hints were English in every game, like the rest of the interface.
 *
 * HIS VOICE too: each translated line is recorded in the same voice as the English one
 * (`public/host-voice/<code>/<hintId>.mp3`, by `scripts/record-host-hints.ts --language all`;
 * ElevenLabs reads the translation with the language's code). `hintAudio` gives the file.
 *
 * English is not stored here: it is the catalog itself (`host.line`, `text`, `when`).
 * Translated by hand by Claude, not by the translation script the game's lines use
 * (`scripts/translate-game-text.ts`), and not yet read by a native speaker of any of them.
 * `helper-hints-locales.test.ts` fails when a language misses a line, so a new or reworded
 * English hint means updating all thirteen here.
 */

export interface HintUiCopy {
    /** The name over his bubble. */
    host: string;
    gotIt: string;
    hideHints: string;
    back: string;
    next: string;
    done: string;
    /** "2 of 6": `{n}` and `{total}` are replaced. */
    of: string;
    closeLabel: string;
}

interface HintLocale {
    /** What is shown for each hint, by hint id (the Host's line; `hints_off` is the plain note). */
    lines: Record<string, string>;
    /** The walkthrough's "when you will meet it" line, by hint id. */
    when: Record<string, string>;
    ui: HintUiCopy;
}

const ENGLISH_UI: HintUiCopy = {
    host: 'The Host', gotIt: 'Got it', hideHints: 'Hide hints', back: 'Back', next: 'Next', done: 'Done', of: '{n} of {total}', closeLabel: 'Close the hints',
};

/** The same five moments for every language, spelled out per hint id below. */
const whens = (anyTime: string, day: string, quiet: string, inputOpen: string, halfDone: string): Record<string, string> => ({
    voices: anyTime, introduce: day, player_card: anyTime, talk_without_typing: quiet, compose_tools: inputOpen, vote_open: halfDone, hints_off: anyTime,
});

export const HINT_LOCALES: Record<string, HintLocale> = {
    es: {
        lines: {
            voices: 'Soy tu Anfitrión y te guiaré en tu primera partida. Si prefieres leer, solo siléncieme.',
            introduce: 'Te están esperando. Diles quién eres. Algunos de ellos ya están mintiendo.',
            player_card: '¿Alguien te intriga? Haz clic en él. Verás quién es y qué mente se esconde tras la máscara.',
            talk_without_typing: 'No tienes que hablar tú todo el tiempo. Con estos botones, los demás siguen sin ti.',
            compose_tools: '¿Te faltan las palabras? Deja que te sugiera una respuesta, o simplemente dila en voz alta.',
            vote_open: 'Ya has oído bastante para acusar a alguien. Abre la votación ahora, o espera. Al cien por cien, la abro yo.',
            hints_off: 'Las pistas están desactivadas. Pulsa aquí para volver a activarlas.',
        },
        when: whens('En cualquier momento', 'Durante el debate del día', 'Durante el debate del día, cuando nadie está respondiendo', 'Cuando el cuadro de mensaje está abierto', 'Durante el debate del día, cuando va por la mitad'),
        ui: {host: 'El Anfitrión', gotIt: 'Entendido', hideHints: 'Ocultar pistas', back: 'Atrás', next: 'Siguiente', done: 'Listo', of: '{n} de {total}', closeLabel: 'Cerrar las pistas'},
    },
    pt: {
        lines: {
            voices: 'Sou o seu Anfitrião e vou guiá-lo na sua primeira partida. Se preferir ler, é só me silenciar.',
            introduce: 'Estão à sua espera. Diga quem você é. Alguns deles já estão mentindo.',
            player_card: 'Curioso sobre alguém? Clique nele. Você verá quem é, e que mente está por trás da máscara.',
            talk_without_typing: 'Você não precisa falar o tempo todo. Com estes botões, os outros continuam sem você.',
            compose_tools: 'Faltam palavras? Deixe-me sugerir uma resposta, ou simplesmente diga em voz alta.',
            vote_open: 'Você já ouviu o bastante para acusar alguém. Abra a votação agora, ou espere. Aos cem por cento, eu mesmo a abro.',
            hints_off: 'As dicas estão desligadas. Pressione aqui para ligá-las de novo.',
        },
        when: whens('A qualquer momento', 'Durante a discussão do dia', 'Durante a discussão do dia, quando ninguém está respondendo', 'Quando a caixa de mensagem está aberta', 'Durante a discussão do dia, quando chega à metade'),
        ui: {host: 'O Anfitrião', gotIt: 'Entendi', hideHints: 'Ocultar dicas', back: 'Voltar', next: 'Próxima', done: 'Concluir', of: '{n} de {total}', closeLabel: 'Fechar as dicas'},
    },
    fr: {
        lines: {
            voices: 'Je suis votre Hôte, et je vous guiderai pendant votre première partie. Si vous préférez lire, coupez simplement ma voix.',
            introduce: 'Ils vous attendent. Dites-leur qui vous êtes. Certains d’entre eux mentent déjà.',
            player_card: 'Quelqu’un vous intrigue ? Cliquez dessus. Vous verrez qui il est, et quel esprit se cache derrière le masque.',
            talk_without_typing: 'Vous n’avez pas à tout dire vous-même. Ces boutons laissent les autres continuer sans vous.',
            compose_tools: 'Les mots vous manquent ? Laissez-moi vous suggérer une réponse, ou dites-la simplement à voix haute.',
            vote_open: 'Vous en avez assez entendu pour accuser quelqu’un. Lancez le vote maintenant, ou attendez. À cent pour cent, je le lance moi-même.',
            hints_off: 'Les astuces sont désactivées. Appuyez ici pour les réactiver.',
        },
        when: whens('À tout moment', 'Pendant la discussion du jour', 'Pendant la discussion du jour, quand personne ne répond', 'Quand la zone de message est ouverte', 'Pendant la discussion du jour, une fois à mi-parcours'),
        ui: {host: 'L’Hôte', gotIt: 'Compris', hideHints: 'Masquer les astuces', back: 'Retour', next: 'Suivant', done: 'Terminé', of: '{n} sur {total}', closeLabel: 'Fermer les astuces'},
    },
    de: {
        lines: {
            voices: 'Ich bin dein Gastgeber und führe dich durch dein erstes Spiel. Wenn du lieber liest, schalte mich einfach stumm.',
            introduce: 'Sie warten auf dich. Sag ihnen, wer du bist. Einige von ihnen lügen bereits.',
            player_card: 'Neugierig auf jemanden? Klick ihn an. Du siehst, wer er ist und welcher Geist hinter der Maske steckt.',
            talk_without_typing: 'Du musst nicht alles selbst sagen. Mit diesen Knöpfen reden die anderen ohne dich weiter.',
            compose_tools: 'Fehlen dir die Worte? Lass mich eine Antwort vorschlagen, oder sprich sie einfach laut aus.',
            vote_open: 'Du hast genug gehört, um jemanden zu beschuldigen. Starte die Abstimmung jetzt, oder warte. Bei hundert Prozent starte ich sie selbst.',
            hints_off: 'Die Hinweise sind aus. Drück hier, um sie wieder einzuschalten.',
        },
        when: whens('Jederzeit', 'Während der Tagesdiskussion', 'Während der Tagesdiskussion, wenn niemand antwortet', 'Wenn das Nachrichtenfeld geöffnet ist', 'Während der Tagesdiskussion, sobald sie zur Hälfte vorbei ist'),
        ui: {host: 'Der Gastgeber', gotIt: 'Verstanden', hideHints: 'Hinweise ausblenden', back: 'Zurück', next: 'Weiter', done: 'Fertig', of: '{n} von {total}', closeLabel: 'Hinweise schließen'},
    },
    it: {
        lines: {
            voices: 'Sono il tuo Ospite e ti guiderò nella tua prima partita. Se preferisci leggere, basta silenziarmi.',
            introduce: 'Ti stanno aspettando. Di’ loro chi sei. Alcuni di loro stanno già mentendo.',
            player_card: 'Qualcuno ti incuriosisce? Cliccalo. Vedrai chi è, e quale mente si nasconde dietro la maschera.',
            talk_without_typing: 'Non devi parlare sempre tu. Con questi pulsanti gli altri vanno avanti senza di te.',
            compose_tools: 'Ti mancano le parole? Lascia che ti suggerisca una risposta, oppure dilla semplicemente ad alta voce.',
            vote_open: 'Hai sentito abbastanza per accusare qualcuno. Apri la votazione adesso, oppure aspetta. Al cento per cento la apro io.',
            hints_off: 'I suggerimenti sono disattivati. Premi qui per riattivarli.',
        },
        when: whens('In qualsiasi momento', 'Durante la discussione del giorno', 'Durante la discussione del giorno, quando nessuno sta rispondendo', 'Quando la casella del messaggio è aperta', 'Durante la discussione del giorno, quando è a metà'),
        ui: {host: 'L’Ospite', gotIt: 'Capito', hideHints: 'Nascondi suggerimenti', back: 'Indietro', next: 'Avanti', done: 'Fine', of: '{n} di {total}', closeLabel: 'Chiudi i suggerimenti'},
    },
    nl: {
        lines: {
            voices: 'Ik ben je Gastheer en ik leid je door je eerste spel. Lees je liever, zet mij dan gewoon op stil.',
            introduce: 'Ze wachten op je. Vertel ze wie je bent. Sommigen van hen liegen al.',
            player_card: 'Nieuwsgierig naar iemand? Klik erop. Je ziet wie het is, en welk brein er achter het masker zit.',
            talk_without_typing: 'Je hoeft niet al het praten zelf te doen. Met deze knoppen gaan de anderen zonder jou verder.',
            compose_tools: 'Geen woorden? Laat mij een antwoord voorstellen, of zeg het gewoon hardop.',
            vote_open: 'Je hebt genoeg gehoord om iemand te beschuldigen. Start de stemming nu, of wacht. Bij honderd procent start ik haar zelf.',
            hints_off: 'De hints staan uit. Druk hier om ze weer aan te zetten.',
        },
        when: whens('Op elk moment', 'Tijdens de dagdiscussie', 'Tijdens de dagdiscussie, wanneer niemand antwoordt', 'Wanneer het berichtvak open is', 'Tijdens de dagdiscussie, zodra die halverwege is'),
        ui: {host: 'De Gastheer', gotIt: 'Begrepen', hideHints: 'Hints verbergen', back: 'Terug', next: 'Volgende', done: 'Klaar', of: '{n} van {total}', closeLabel: 'Hints sluiten'},
    },
    pl: {
        lines: {
            voices: 'Jestem twoim Gospodarzem i poprowadzę cię przez twoją pierwszą grę. Jeśli wolisz czytać, po prostu mnie wycisz.',
            introduce: 'Czekają na ciebie. Powiedz im, kim jesteś. Niektórzy z nich już kłamią.',
            player_card: 'Ktoś cię ciekawi? Kliknij go. Zobaczysz, kim jest i jaki umysł kryje się za maską.',
            talk_without_typing: 'Nie musisz mówić przez cały czas. Dzięki tym przyciskom inni rozmawiają dalej bez ciebie.',
            compose_tools: 'Brakuje ci słów? Pozwól, że podpowiem odpowiedź, albo po prostu powiedz ją na głos.',
            vote_open: 'Słyszałeś już dość, by kogoś oskarżyć. Rozpocznij głosowanie teraz albo poczekaj. Przy stu procentach rozpocznę je sam.',
            hints_off: 'Podpowiedzi są wyłączone. Naciśnij tutaj, aby włączyć je ponownie.',
        },
        when: whens('W dowolnej chwili', 'Podczas dziennej dyskusji', 'Podczas dziennej dyskusji, gdy nikt nie odpowiada', 'Gdy pole wiadomości jest otwarte', 'Podczas dziennej dyskusji, gdy minie jej połowa'),
        ui: {host: 'Gospodarz', gotIt: 'Rozumiem', hideHints: 'Ukryj podpowiedzi', back: 'Wstecz', next: 'Dalej', done: 'Gotowe', of: '{n} z {total}', closeLabel: 'Zamknij podpowiedzi'},
    },
    uk: {
        lines: {
            voices: 'Я ваш Господар, і я проведу вас через вашу першу гру. Якщо вам зручніше читати, просто вимкніть мій голос.',
            introduce: 'Вони чекають на вас. Скажіть їм, хто ви. Дехто з них уже бреше.',
            player_card: 'Хтось вас зацікавив? Натисніть на нього. Ви побачите, хто це і чий розум ховається за маскою.',
            talk_without_typing: 'Вам не обов’язково весь час говорити самому. Ці кнопки дають іншим продовжити без вас.',
            compose_tools: 'Бракує слів? Дозвольте підказати відповідь, або просто скажіть її вголос.',
            vote_open: 'Ви почули достатньо, щоб когось звинуватити. Почніть голосування зараз або зачекайте. На ста відсотках я почну його сам.',
            hints_off: 'Підказки вимкнено. Натисніть тут, щоб увімкнути їх знову.',
        },
        when: whens('Будь-коли', 'Під час денного обговорення', 'Під час денного обговорення, коли ніхто не відповідає', 'Коли поле повідомлення відкрите', 'Під час денного обговорення, коли минула його половина'),
        ui: {host: 'Господар', gotIt: 'Зрозуміло', hideHints: 'Сховати підказки', back: 'Назад', next: 'Далі', done: 'Готово', of: '{n} з {total}', closeLabel: 'Закрити підказки'},
    },
    ru: {
        lines: {
            voices: 'Я ваш Хозяин, и я проведу вас через вашу первую игру. Если вам удобнее читать, просто выключите мой голос.',
            introduce: 'Они ждут вас. Скажите им, кто вы. Кто-то из них уже лжёт.',
            player_card: 'Кто-то вас заинтересовал? Нажмите на него. Вы увидите, кто это и чей разум скрывается за маской.',
            talk_without_typing: 'Вам не обязательно всё время говорить самому. Эти кнопки дают остальным продолжить без вас.',
            compose_tools: 'Не хватает слов? Позвольте подсказать ответ, или просто произнесите его вслух.',
            vote_open: 'Вы услышали достаточно, чтобы кого-то обвинить. Начните голосование сейчас или подождите. На ста процентах я начну его сам.',
            hints_off: 'Подсказки выключены. Нажмите здесь, чтобы включить их снова.',
        },
        when: whens('В любой момент', 'Во время дневного обсуждения', 'Во время дневного обсуждения, когда никто не отвечает', 'Когда поле сообщения открыто', 'Во время дневного обсуждения, когда прошла его половина'),
        ui: {host: 'Хозяин', gotIt: 'Понятно', hideHints: 'Скрыть подсказки', back: 'Назад', next: 'Далее', done: 'Готово', of: '{n} из {total}', closeLabel: 'Закрыть подсказки'},
    },
    tr: {
        lines: {
            voices: 'Ben Ev Sahibinizim ve ilk oyununuzda size rehberlik edeceğim. Okumayı tercih ederseniz, sesimi kapatmanız yeterli.',
            introduce: 'Sizi bekliyorlar. Onlara kim olduğunuzu söyleyin. İçlerinden bazıları şimdiden yalan söylüyor.',
            player_card: 'Birini mi merak ettiniz? Üzerine tıklayın. Kim olduğunu ve maskenin ardında hangi zihnin olduğunu göreceksiniz.',
            talk_without_typing: 'Bütün konuşmayı sizin yapmanız gerekmiyor. Bu düğmelerle diğerleri siz olmadan devam eder.',
            compose_tools: 'Söz mü bulamıyorsunuz? Size bir cevap önereyim, ya da sadece yüksek sesle söyleyin.',
            vote_open: 'Birini suçlamaya yetecek kadar dinlediniz. Oylamayı şimdi başlatın ya da bekleyin. Yüzde yüzde ben başlatırım.',
            hints_off: 'İpuçları kapalı. Yeniden açmak için buna basın.',
        },
        when: whens('Her zaman', 'Gündüz tartışması sırasında', 'Gündüz tartışması sırasında, kimse cevap vermiyorken', 'Mesaj kutusu açıkken', 'Gündüz tartışması sırasında, yarısı geçince'),
        ui: {host: 'Ev Sahibi', gotIt: 'Anladım', hideHints: 'İpuçlarını gizle', back: 'Geri', next: 'İleri', done: 'Bitti', of: '{n} / {total}', closeLabel: 'İpuçlarını kapat'},
    },
    ja: {
        lines: {
            voices: '私はこのゲームのホストです。最初のゲームをご案内します。読むほうがお好みなら、私の声を消してください。',
            introduce: '皆があなたを待っています。自分が何者か伝えてください。すでに嘘をついている者もいます。',
            player_card: '気になる人がいますか？クリックしてください。その人が誰か、そして仮面の奥にどんな頭脳がいるかが分かります。',
            talk_without_typing: 'あなたがすべて話す必要はありません。これらのボタンで、他の人たちがあなた抜きで話を続けます。',
            compose_tools: '言葉が出てきませんか？私が返事を提案します。あるいは、声に出して言うだけでもかまいません。',
            vote_open: '誰かを告発するには十分に聞きました。今すぐ投票を始めるか、待ってください。百パーセントになれば、私が始めます。',
            hints_off: 'ヒントはオフです。もう一度オンにするには、ここを押してください。',
        },
        when: whens('いつでも', '昼の議論中', '昼の議論中、誰も答えていないとき', 'メッセージ欄を開いているとき', '昼の議論中、半分まで進んだとき'),
        ui: {host: 'ホスト', gotIt: '了解', hideHints: 'ヒントを隠す', back: '戻る', next: '次へ', done: '完了', of: '{n} / {total}', closeLabel: 'ヒントを閉じる'},
    },
    ko: {
        lines: {
            voices: '저는 당신의 호스트입니다. 첫 게임을 안내해 드리겠습니다. 읽는 편이 좋다면 제 목소리를 끄면 됩니다.',
            introduce: '모두가 당신을 기다리고 있습니다. 당신이 누구인지 말해 주세요. 그들 중 몇몇은 이미 거짓말을 하고 있습니다.',
            player_card: '누군가 궁금한가요? 클릭해 보세요. 그가 누구인지, 그리고 가면 뒤에 어떤 두뇌가 있는지 보게 됩니다.',
            talk_without_typing: '당신이 모든 말을 할 필요는 없습니다. 이 버튼들을 누르면 다른 이들이 당신 없이 대화를 이어 갑니다.',
            compose_tools: '할 말이 떠오르지 않나요? 제가 답을 제안해 드리거나, 그냥 소리 내어 말해도 됩니다.',
            vote_open: '누군가를 고발할 만큼 충분히 들었습니다. 지금 투표를 시작하거나 기다리세요. 백 퍼센트가 되면 제가 직접 시작합니다.',
            hints_off: '힌트가 꺼져 있습니다. 다시 켜려면 이것을 누르세요.',
        },
        when: whens('언제든지', '낮 토론 중', '낮 토론 중, 아무도 대답하지 않을 때', '메시지 입력창이 열려 있을 때', '낮 토론 중, 절반이 지났을 때'),
        ui: {host: '호스트', gotIt: '알겠습니다', hideHints: '힌트 숨기기', back: '이전', next: '다음', done: '완료', of: '{n} / {total}', closeLabel: '힌트 닫기'},
    },
    zh: {
        lines: {
            voices: '我是你的主持人，我会带你完成第一局游戏。如果你更喜欢阅读，把我静音就好。',
            introduce: '他们在等你。告诉他们你是谁。他们当中已经有人在说谎了。',
            player_card: '对某个人好奇吗？点击他。你会看到他是谁，以及面具背后是哪个头脑。',
            talk_without_typing: '你不必一个人说个不停。用这些按钮，其他人会在没有你的情况下继续交谈。',
            compose_tools: '不知道说什么？让我为你建议一个回答，或者直接把它说出来。',
            vote_open: '你听到的已经足够指控某个人了。现在发起投票，或者再等等。到百分之百时，我会亲自发起。',
            hints_off: '提示已关闭。按这里可以重新打开。',
        },
        when: whens('任何时候', '白天讨论期间', '白天讨论期间，没有人在回答时', '消息框打开时', '白天讨论期间，进行到一半时'),
        ui: {host: '主持人', gotIt: '知道了', hideHints: '隐藏提示', back: '上一条', next: '下一条', done: '完成', of: '{n} / {total}', closeLabel: '关闭提示'},
    },
};

/** Every hint id that has words to translate. */
export const HINT_IDS: readonly string[] = [...HELPER_HINTS.map(hint => hint.id), HINTS_OFF_HINT.id];

/** The interface words around a hint, in the game's language (English when the language has none). */
export function hintUi(language: string | undefined): HintUiCopy {
    return (language && HINT_LOCALES[language]?.ui) || ENGLISH_UI;
}

/** What a hint says on screen in the game's language: the Host's line where he has one. */
export function hintLine(hint: HelperHint, language: string | undefined): string {
    return (language && HINT_LOCALES[language]?.lines[hint.id]) || hint.host?.line || hint.text;
}

/** The walkthrough's "when you will meet it" line in the game's language. */
export function hintWhen(hint: HelperHint, language: string | undefined): string {
    return (language && HINT_LOCALES[language]?.when[hint.id]) || hint.when;
}

/**
 * The recording of the Host's line in the game's language, or null for a hint he does not
 * say. A translated line that is reworded must be recorded again
 * (`scripts/record-host-hints.ts --language <code> --hint <id> --force`).
 */
export function hintAudio(hint: HelperHint, language: string | undefined): string | null {
    if (!hint.host) return null;
    return language && HINT_LOCALES[language]?.lines[hint.id] ? `/host-voice/${language}/${hint.id}.mp3` : hint.host.audio;
}
