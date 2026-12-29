import type { RoomNotice } from '../../framework/room/room';
import type { BestOf } from '../../framework/room/series';

/**
 * Every text the player sees, in both languages. Plain data and functions
 * without React Native, so that tests and any thread can load it.
 *
 * Rules for changing a text:
 * - Write it in the case it is shown in. toUpperCase() turns the Turkish i into
 *   the wrong letter.
 * - In Turkish, never attach a suffix to a name or a number that is passed in:
 *   the right one depends on its vowels. Build the sentence around it.
 * - One word per thing. Round: "el". Match, which is the whole best-of-N: "maç".
 *   Host: "oyun kurmak". Join: "katılmak". Rematch: "rövanş".
 *   The lobby has no name: it is where the two choose a game.
 *   The code never says "series" to the player.
 * - Turkish says "sen". The plural is only for both players together.
 * - Say what to do next, and never whose fault it is.
 */

export type Lang = 'en' | 'tr';

const en = {
  // --- used on several screens ---
  appTitle: 'Bluetooth Games',
  back: 'Back',
  ok: 'OK',
  cancel: 'Cancel',
  tryAgain: 'Try again',
  leave: 'Leave',
  backToLobby: 'Choose another game',
  waitingForFriend: 'Waiting for your friend…',
  /** Shown for a player who has not typed a name. */
  noName: 'Player',

  // --- home ---
  nickname: 'Your name',
  host: 'Host a game',
  join: 'Join a game',
  hostOnly: 'This phone can host but not join. Ask your friend to join you.',
  language: 'Language',
  /** This language's own name for itself. */
  languageName: 'English',
  sound: 'Sound',
  vibration: 'Vibration',

  // --- before Android's own dialogs, by PrimerStep ---
  primers: {
    bluetooth: {
      explain: {
        title: 'Connect your phones',
        body: 'You play over Bluetooth, so Android will ask if the game may connect to nearby devices.',
        button: 'Continue',
      },
      denied: {
        title: 'Connect your phones',
        body: "Without this permission the two phones can't connect to each other.",
        button: 'Allow',
      },
      open_settings: {
        title: 'Connect your phones',
        body: 'In Settings, open Permissions and turn on “Nearby devices”, then come back here.',
        button: 'Open settings',
      },
    },
    // A refusal here is not final: the host screen says `notVisible` and offers `makeVisible`.
    visible: {
      explain: {
        title: 'Let your friend find you',
        body: "Android will now ask to make this phone visible to other devices for a few minutes, so that your friend's phone can find it.",
        button: 'Continue',
      },
    },
    camera: {
      explain: {
        title: 'Scan the QR code',
        body: "The camera is only used to read the QR code on your friend's screen.",
        button: 'Continue',
      },
      denied: {
        title: 'Scan the QR code',
        body: 'Scanning needs the camera. You can also go back and pick your friend from the list.',
        button: 'Allow',
      },
      open_settings: {
        title: 'Scan the QR code',
        body: 'In Settings, open Permissions and turn on the camera. Or go back and pick your friend from the list.',
        button: 'Open settings',
      },
    },
  },

  // --- hosting ---
  gameCode: 'Game code',
  qrHint: 'Your friend can scan this QR code or pick you from their list.',
  notVisible: "Your friend's phone can't find this one right now.",
  makeVisible: 'Make visible',

  // --- joining ---
  gamesNearby: 'Games nearby',
  noGamesYet: 'Looking for games nearby…',
  noGamesYetBody: 'Ask your friend to host a game. It will show up here.',
  searching: "Looking for your friend's phone…",
  searchingBody: "This can take a little while, and that's normal. Keep the phones close.",
  scanQr: 'Scan QR code',
  scanHint: "Point the camera at the QR code on your friend's screen.",
  unrelatedQr: "That's a different QR code. Scan the one on your friend's screen.",
  cameraFailed: "The camera didn't start. Go back and pick your friend from the list.",

  // --- lobby ---
  you: 'You',
  connectedTo: (name: string) => `Connected to ${name}`,
  chooseGame: 'Choose a game',
  /** Below the title, by who has chosen. */
  bothChoose: 'Both of you choose. When you choose the same game, it starts.',
  friendChooses: (name: string) => `Waiting for ${name} to choose the same game…`,
  friendWants: (name: string, game: string) => `${name} wants to play ${game}. Choose it too and it starts.`,
  choseDifferent: 'You chose different games. Agree on one to start.',
  starting: 'Here we go!',
  /** By game id. */
  gameNames: { 1: 'Tic-tac-toe', 2: 'Pong', 3: 'Sea Battle', 4: 'Card Match 4×4', 5: 'Card Match 6×6', 6: 'Darts 501', 7: 'Find the Face', 8: 'Chess', 9: 'Chess, 10 minutes' } as Readonly<Record<number, string>>,
  gameLines: { 1: 'Three in a row wins', 2: 'First to 7 points', 3: 'Find and sink the hidden fleet', 4: 'Find more pairs, 16 cards', 5: 'Find more pairs, 36 cards', 6: 'From 501 to zero, with a double to finish', 7: 'Ask yes or no, then guess who it is', 8: 'No clock, take your time', 9: '10 minutes for each player' } as Readonly<Record<number, string>>,
  howManyRounds: 'How many rounds?',
  bestOf: { 1: 'One round', 3: 'Best of 3', 5: 'Best of 5' } satisfies Record<BestOf, string>,
  /** For the guest, who cannot change it. `rounds` is one of bestOf. */
  roundsByFriend: (name: string, rounds: string) => `Rounds, set by ${name}: ${rounds}`,
  powerSaveMine: 'Battery saver is on. Games may lag on this phone.',
  powerSavePeer: (name: string) => `Battery saver is on on ${name}'s phone. Games may lag.`,
  /**
   * By RoomNotice kind. Both players read them. `peer_left_match` also comes after a finished match, when the friend
   * turns down a rematch. `match_failed` only comes from a desync.
   */
  notices: {
    peer_left_match: "Your friend went back to choosing a game, so you're both here.",
    game_mismatch: 'Your phones have different versions of this game. Try another game, or update the app on both phones.',
    match_failed: 'The match went differently on the two phones, so it was stopped. The two of you can go on with a new one.',
  } satisfies Record<RoomNotice['kind'], string>,

  // --- match ---
  yourTurn: 'Your turn',
  friendsTurn: "Your friend's turn",
  roundWon: 'You won this round!',
  roundLost: 'Your friend won this round',
  roundDraw: "Draw! This round doesn't count.",
  /** After the reveal in a game with secrets: something did not fit. */
  roundCheated: {
    mine: 'What you hid and what you answered did not fit in this round. The point goes to your friend.',
    theirs: 'Your friend cheated in this round. The point is yours!',
    both: "Both of you cheated. This round doesn't count.",
  },
  /** For screen readers, which cannot make sense of "2 – 1". */
  scoreSpoken: (mine: number, theirs: number) => `You ${mine}, your friend ${theirs}`,
  cellEmpty: (cell: number) => `Square ${cell}, empty`,
  cellTaken: (cell: number, mark: string) => `Square ${cell}, ${mark}`,
  pongField: 'Pong field. Slide your finger to move your paddle.',
  sea: {
    place: 'Place your ships',
    placeHint: 'Tap a ship to pick it, then a square to move it there. Tap it again to turn it.',
    tooClose: 'Red ships are too close to another one. Ships may not touch, not even at the corners.',
    random: 'Random fleet',
    ready: 'Ready',
    friendReady: 'Your friend is ready',
    checking: 'Checking the boards…',
    yourShips: 'Your ships',
    afloat: 'Still to sink',
    /** For screen readers. */
    ship: (length: number) => `ship of ${length}`,
    marks: { '': 'not shot at', miss: 'miss', hit: 'hit', sunk: 'sunk', water: 'empty water' },
    nothing: 'water',
  },
  memory: {
    /** While two cards that differ are face up. */
    noMatch: 'No match',
    pairs: 'Pairs',
    /** For screen readers. `picture` is an emoji, which they read out by themselves. */
    faceDown: (card: number) => `Card ${card}, face down`,
    faceUp: (card: number, picture: string) => `Card ${card}, ${picture}`,
    taken: { mine: 'yours', theirs: "your friend's" },
  },
  darts: {
    /** Between the two scores. */
    left: 'left to score',
    /** Until the first dart. */
    howTo: 'Touch to stop, touch again to throw',
    bust: 'Bust! It does not count',
    /** For screen readers. */
    board: 'Dartboard',
    miss: 'Missed the board',
    bull: 'Bullseye',
    outer_bull: 'Outer bull',
    single: (n: number) => `Single ${n}`,
    double: (n: number) => `Double ${n}`,
    treble: (n: number) => `Treble ${n}`,
  },
  chess: {
    offerDraw: 'Offer a draw',
    resign: 'Resign',
    /** Asks once more. The button below it says `resign` again. */
    resignSure: 'Give up this round?',
    offered: 'You have offered a draw',
    friendOffers: 'Your friend offers a draw',
    accept: 'Accept',
    decline: 'Decline',
    check: 'Check!',
    /** Hands the game to another app, as text in the PGN format. */
    share: 'Share',
    shareLabel: 'Share the moves',
    promoteTo: 'What should the pawn become?',
    /** Until the first move. */
    noMoves: 'The moves will be listed here',
    myTime: 'Your time',
    friendsTime: "Your friend's time",
    ends: {
      checkmate: 'Checkmate',
      stalemate: 'Stalemate: no legal move',
      material: 'Draw: too few pieces to mate',
      fifty: 'Draw: 50 moves without progress',
      repetition: 'Draw: same position 3 times',
      agreed: 'Draw agreed',
      /** A draw on time: the other one has only a king left. */
      timeDraw: 'Time is up, but a lone king cannot win',
      resign: { won: 'Your friend resigned', lost: 'You resigned' },
      time: { won: "Your friend's time is up", lost: 'Your time is up' },
    },
    /** For screen readers, by kind (games/chess/board.ts). */
    pieces: { 1: 'pawn', 2: 'knight', 3: 'bishop', 4: 'rook', 5: 'queen', 6: 'king' } as Readonly<Record<number, string>>,
    square: {
      empty: (name: string) => `${name}, empty`,
      mine: (name: string, piece: string) => `${name}, your ${piece}`,
      theirs: (name: string, piece: string) => `${name}, your friend's ${piece}`,
    },
    canGo: 'can move here',
  },
  /** What can be asked, and the names, are in games/findface/cast.json. */
  face: {
    pick: 'Pick your character',
    pickHint: 'Your friend will try to find out who it is.',
    holdHint: 'Hold a face to read about it.',
    random: 'Pick for me',
    ready: 'Ready',
    friendReady: 'Your friend is ready',
    checking: 'Checking the answers…',
    /** The player's own character. */
    you: (name: string) => `You are ${name}`,
    /** Once the round is over. */
    friendWas: (name: string) => `Your friend was ${name}`,
    /** Until the first question. */
    howTo: 'Tap a face to flip it down. Hold it to read about it.',
    youAsked: 'You',
    friendAsked: 'Friend',
    yes: 'Yes',
    no: 'No',
    undo: 'Undo',
    ask: 'Ask',
    askWhat: 'What do you want to ask?',
    guess: 'Guess',
    guessWho: 'Who is it?',
    guessHint: 'Tap a face. A wrong guess loses the round.',
    guessName: (name: string) => `Guess ${name}`,
    /** For screen readers. */
    down: 'flipped down',
  },
  /** Android's back during a round, because a slide of the thumb can be taken for it. */
  backAgain: 'Press back again to leave',

  // --- between rounds and after the match ---
  score: 'Score',
  nextRoundIn: (seconds: number) => `Next round in ${seconds}…`,
  nextRound: 'Next round',
  matchWon: 'You won the match!',
  matchLost: 'Your friend won the match',
  rematch: 'Rematch',
  friendWantsRematch: 'Your friend wants a rematch',

  // --- the link is in trouble ---
  holdOn: 'Hold on…',
  holdOnBody: 'The connection is slow.',
  reconnecting: 'Reconnecting',
  reconnectingBody: 'Your score is safe. This round will start again.',
  /** In the lobby there is no score yet. */
  reconnectingLobbyBody: "You'll go on as soon as your friend's phone answers.",
  /** Between two rounds, or after the match: no round was broken off. */
  reconnectingBetweenBody: "Your score is safe. You'll go on as soon as your friend's phone answers.",
  gaveUp: "Couldn't reconnect",
  gaveUpBody: 'Keep the phones close and Bluetooth on.',

  // --- simulated mode ---
  simulatedPhone: 'Simulated phone',
  cutLink: 'Cut link',

  // --- why it ended; lobbyMessages.ts picks one ---
  ends: {
    left: { title: 'You left the game', body: 'The connection was closed.' },
    peerLeft: { title: 'Your friend left', body: 'They ended the game.' },
    gameMismatch: {
      title: 'Different game versions',
      body: 'You and your friend have different versions of this game. Update the app on both phones and try again.',
    },
    desync: {
      title: 'Game out of sync',
      body: 'The two phones disagreed about the game, so it was stopped. Start a new game to keep playing.',
    },
    badMessage: {
      title: 'Connection problem',
      body: "Your friend's phone sent something this app does not understand. Make sure you both have the latest version.",
    },
    sendFailed: { title: 'Connection problem', body: 'The connection fell too far behind. Reconnect to keep playing.' },
    updateMine: {
      title: 'Update needed',
      body: 'Your friend has a newer version of the app. Update the app on this phone to play together.',
    },
    updateTheirs: {
      title: 'Update needed',
      body: "Your friend's app is out of date. Ask them to update it, then connect again.",
    },
    bothHost: { title: "Couldn't connect", body: 'Both phones tried to host. One of you should join instead.' },
    incompatible: { title: "Couldn't connect", body: 'The other device is not running a compatible version of this game.' },
    noAnswer: { title: "Couldn't connect", body: "Your friend's phone didn't answer. Keep the phones close and try again." },
    linkLost: { title: 'Connection lost', body: 'The Bluetooth connection dropped. Keep the phones close and reconnect.' },

    roomLeft: { title: 'You left the game', body: 'To play again, one of you hosts and the other joins.' },
    roomPeerLeft: { title: 'Your friend left', body: 'To play again, one of you hosts and the other joins.' },
    wrongHost: {
      title: "That's a different game",
      body: 'Pick your friend from the list again, or scan the QR code on their screen.',
    },
    hostBusy: {
      title: 'This game is full',
      body: "Someone else is already playing with your friend. Try again when they're done.",
    },
  },

  // --- the radio says no, while hosting or joining ---
  problems: {
    notFound: {
      title: "Couldn't find your friend",
      body: 'Ask them to keep the game code on their screen and their phone visible. Hold the phones close and try again.',
    },
    bluetoothOff: { title: 'Bluetooth is off', body: 'Turn on Bluetooth and try again.' },
    permissionDenied: {
      title: 'Permission needed',
      body: 'Allow access to nearby devices so that the phones can connect, then try again.',
    },
    unsupported: {
      title: "This phone can't do that",
      body: 'Swap roles: if you were hosting, let your friend host. If you were joining, host the game yourself.',
    },
    advertiseFailed: { title: "Couldn't host the game", body: 'Turn Bluetooth off and on, then try again.' },
    scanFailed: { title: "Couldn't search for games", body: 'Turn Bluetooth off and on, then try again.' },
  },
};

export type Strings = typeof en;

const tr: Strings = {
  // --- used on several screens ---
  appTitle: 'Bluetooth Oyunları',
  back: 'Geri',
  ok: 'Tamam',
  cancel: 'Vazgeç',
  tryAgain: 'Tekrar dene',
  leave: 'Ayrıl',
  backToLobby: 'Başka oyun seç',
  waitingForFriend: 'Arkadaşın bekleniyor…',
  noName: 'Oyuncu',

  // --- home ---
  nickname: 'Adın',
  host: 'Oyun kur',
  join: 'Oyuna katıl',
  hostOnly: 'Bu telefon oyun kurabilir ama katılamaz. Arkadaşın sana katılsın.',
  language: 'Dil',
  languageName: 'Türkçe',
  sound: 'Ses',
  vibration: 'Titreşim',

  // --- before Android's own dialogs, by PrimerStep ---
  primers: {
    bluetooth: {
      explain: {
        title: 'Telefonları bağlayalım',
        body: 'Oyun Bluetooth ile oynandığı için Android senden yakındaki cihazlara bağlanma izni isteyecek.',
        button: 'Devam et',
      },
      denied: {
        title: 'Telefonları bağlayalım',
        body: 'Bu izin olmadan telefonlar birbirine bağlanamıyor.',
        button: 'İzin ver',
      },
      open_settings: {
        title: 'Telefonları bağlayalım',
        body: 'Ayarlarda İzinler bölümünden “Yakındaki cihazlar” iznini aç, sonra buraya dön.',
        button: 'Ayarları aç',
      },
    },
    visible: {
      explain: {
        title: 'Arkadaşın seni bulsun',
        body: 'Arkadaşının telefonu seninkini bulabilsin diye Android, bu telefonu birkaç dakikalığına diğer cihazlara görünür yapmak için izin isteyecek.',
        button: 'Devam et',
      },
    },
    camera: {
      explain: {
        title: 'QR kodunu okut',
        body: 'Kamera yalnızca arkadaşının ekranındaki QR kodunu okumak için kullanılıyor.',
        button: 'Devam et',
      },
      denied: {
        title: 'QR kodunu okut',
        body: 'Kodu okutmak için kamera gerekiyor. İstersen geri dönüp arkadaşını listeden seçebilirsin.',
        button: 'İzin ver',
      },
      open_settings: {
        title: 'QR kodunu okut',
        body: 'Ayarlarda İzinler bölümünden kamera iznini aç ya da geri dönüp arkadaşını listeden seç.',
        button: 'Ayarları aç',
      },
    },
  },

  // --- hosting ---
  gameCode: 'Oyun kodu',
  qrHint: 'Arkadaşın bu QR kodunu okutabilir ya da seni listeden seçebilir.',
  notVisible: 'Bu telefon şu an arkadaşına görünmüyor.',
  makeVisible: 'Görünür yap',

  // --- joining ---
  gamesNearby: 'Yakındaki oyunlar',
  noGamesYet: 'Yakındaki oyunlar aranıyor…',
  noGamesYetBody: 'Arkadaşın oyun kursun, burada görünecek.',
  searching: 'Arkadaşının telefonu aranıyor…',
  searchingBody: 'Biraz sürebilir, bu normal. Telefonları yakın tut.',
  scanQr: 'QR kodunu okut',
  scanHint: 'Kamerayı arkadaşının ekranındaki QR koduna tut.',
  unrelatedQr: 'Bu başka bir QR kodu. Arkadaşının ekranındakini okut.',
  cameraFailed: 'Kamera açılmadı. Geri dönüp arkadaşını listeden seç.',

  // --- lobby ---
  you: 'Sen',
  connectedTo: (name) => `Bağlı: ${name}`,
  chooseGame: 'Oyun seçin',
  bothChoose: 'İkiniz de seçin. Aynı oyunu seçince oyun başlar.',
  friendChooses: (name) => `Aynı oyunu seçmesi için ${name} bekleniyor…`,
  friendWants: (name, game) => `${name} şunu seçti: ${game}. Sen de seçersen başlar.`,
  choseDifferent: 'Farklı oyunlar seçtiniz. Başlamak için aynı oyunu seçin.',
  starting: 'Başlıyoruz!',
  gameNames: { 1: 'XOX', 2: 'Pong', 3: 'Amiral Battı', 4: 'Kart Eşleştirme 4×4', 5: 'Kart Eşleştirme 6×6', 6: 'Dart 501', 7: 'Yüzü Bul', 8: 'Satranç', 9: 'Satranç, 10 dakika' },
  gameLines: { 1: 'Üç işareti yan yana getiren kazanır', 2: '7 sayıya ulaşan kazanır', 3: 'Gizli filoyu bul ve batır', 4: '16 kartta daha çok çift bul', 5: '36 kartta daha çok çift bul', 6: '501’den sıfıra in, duble ile bitir', 7: 'Evet-hayır soruları sor, kim olduğunu bul', 8: 'Saat yok, acele etme', 9: 'Her oyuncuya 10 dakika' },
  howManyRounds: 'Kaç el?',
  bestOf: { 1: 'Tek el', 3: '2 el alan kazanır', 5: '3 el alan kazanır' },
  roundsByFriend: (name, rounds) => `${name} belirledi: ${rounds}`,
  powerSaveMine: 'Pil tasarrufu açık. Oyun bu telefonda takılabilir.',
  powerSavePeer: (name) => `${name} pil tasarrufu kullanıyor. Oyun takılabilir.`,
  notices: {
    peer_left_match: 'Arkadaşın oyun seçimine döndü. İkiniz de buradasınız.',
    game_mismatch: 'Bu oyunun sürümü iki telefonda farklı. Başka bir oyun dene ya da uygulamayı iki telefonda da güncelle.',
    match_failed: 'Oyun iki telefonda farklı ilerlediği için maç durdu. Yeni bir maçla devam edebilirsiniz.',
  },

  // --- match ---
  yourTurn: 'Sıra sende',
  friendsTurn: 'Sıra arkadaşında',
  roundWon: 'Bu eli kazandın!',
  roundLost: 'Bu eli arkadaşın kazandı',
  roundDraw: 'Berabere! Bu el sayılmıyor.',
  roundCheated: {
    mine: 'Bu elde sakladığınla cevapların birbirini tutmadı. Puan arkadaşının.',
    theirs: 'Arkadaşın bu elde hile yaptı. Puan senin!',
    both: 'İkiniz de hile yaptınız. Bu el sayılmıyor.',
  },
  scoreSpoken: (mine, theirs) => `Sen ${mine}, arkadaşın ${theirs}`,
  cellEmpty: (cell) => `${cell}. kare, boş`,
  cellTaken: (cell, mark) => `${cell}. kare, ${mark}`,
  pongField: 'Pong sahası. Raketini oynatmak için parmağını kaydır.',
  sea: {
    place: 'Gemilerini yerleştir',
    placeHint: 'Seçmek için bir gemiye, taşımak için bir kareye dokun. Döndürmek için gemiye tekrar dokun.',
    tooClose: 'Kırmızı gemiler başka bir gemiye çok yakın. Gemiler köşelerden bile değemez.',
    random: 'Rastgele diz',
    ready: 'Hazırım',
    friendReady: 'Arkadaşın hazır',
    checking: 'Tahtalar kontrol ediliyor…',
    yourShips: 'Senin gemilerin',
    afloat: 'Batırılacaklar',
    ship: (length) => `${length} karelik gemi`,
    marks: { '': 'atış yapılmadı', miss: 'ıska', hit: 'isabet', sunk: 'battı', water: 'boş su' },
    nothing: 'su',
  },
  memory: {
    noMatch: 'Eşleşmedi',
    pairs: 'Çiftler',
    faceDown: (card) => `${card}. kart, kapalı`,
    faceUp: (card, picture) => `${card}. kart, ${picture}`,
    taken: { mine: 'senin', theirs: 'arkadaşının' },
  },
  darts: {
    left: 'kalan sayı',
    howTo: 'İlk dokunuş durdurur, ikincisi atar',
    bust: 'Yandı! Sayılmaz',
    board: 'Dart tahtası',
    miss: 'Tahtaya gelmedi',
    bull: 'Tam orta',
    outer_bull: 'Orta halka',
    single: (n) => `Tek ${n}`,
    double: (n) => `Duble ${n}`,
    treble: (n) => `Üçlü ${n}`,
  },
  chess: {
    offerDraw: 'Beraberlik öner',
    resign: 'Pes et',
    resignSure: 'Bu elde pes ediyor musun?',
    offered: 'Beraberlik önerdin',
    friendOffers: 'Arkadaşın beraberlik öneriyor',
    accept: 'Kabul et',
    decline: 'Reddet',
    check: 'Şah!',
    share: 'Paylaş',
    shareLabel: 'Hamleleri paylaş',
    promoteTo: 'Piyon hangi taş olsun?',
    noMoves: 'Hamleler burada görünecek',
    myTime: 'Senin süren',
    friendsTime: 'Arkadaşının süresi',
    ends: {
      checkmate: 'Şah mat',
      stalemate: 'Pat: yapılacak hamle yok',
      material: 'Berabere: mat için taş yetmiyor',
      fifty: 'Berabere: 50 hamle ilerleme yok',
      repetition: 'Berabere: aynı dizilim 3 kez',
      agreed: 'Beraberlikte anlaştınız',
      timeDraw: 'Süre bitti ama tek şah kazanamaz',
      resign: { won: 'Arkadaşın pes etti', lost: 'Pes ettin' },
      time: { won: 'Arkadaşının süresi bitti', lost: 'Süren bitti' },
    },
    pieces: { 1: 'piyon', 2: 'at', 3: 'fil', 4: 'kale', 5: 'vezir', 6: 'şah' },
    square: {
      empty: (name) => `${name}, boş`,
      mine: (name, piece) => `${name}, senin taşın: ${piece}`,
      theirs: (name, piece) => `${name}, arkadaşının taşı: ${piece}`,
    },
    canGo: 'buraya gidebilir',
  },
  face: {
    pick: 'Karakterini seç',
    pickHint: 'Arkadaşın onu bulmaya çalışacak.',
    holdHint: 'Özelliklerini okumak için bir yüze basılı tut.',
    random: 'Rastgele seç',
    ready: 'Hazırım',
    friendReady: 'Arkadaşın hazır',
    checking: 'Yanıtlar kontrol ediliyor…',
    you: (name) => `Senin karakterin: ${name}`,
    friendWas: (name) => `Arkadaşının karakteri: ${name}`,
    howTo: 'Bir yüzü kapatmak için dokun, özellikleri için basılı tut.',
    youAsked: 'Sen',
    friendAsked: 'Arkadaşın',
    yes: 'Evet',
    no: 'Hayır',
    undo: 'Geri al',
    ask: 'Sor',
    askWhat: 'Ne sormak istiyorsun?',
    guess: 'Tahmin',
    guessWho: 'Kim o?',
    guessHint: 'Bir yüze dokun. Yanlış tahmin eli kaybettirir.',
    guessName: (name) => `Tahminim: ${name}`,
    down: 'kapalı',
  },
  backAgain: 'Ayrılmak için tekrar geri bas',

  // --- between rounds and after the match ---
  score: 'Skor',
  nextRoundIn: (seconds) => `Sonraki ele ${seconds} saniye kaldı`,
  nextRound: 'Sonraki el',
  matchWon: 'Maçı kazandın!',
  matchLost: 'Maçı arkadaşın kazandı',
  rematch: 'Rövanş',
  friendWantsRematch: 'Arkadaşın rövanş istiyor',

  // --- the link is in trouble ---
  holdOn: 'Bir saniye…',
  holdOnBody: 'Bağlantı yavaşladı.',
  reconnecting: 'Yeniden bağlanılıyor',
  reconnectingBody: 'Skorun güvende. Bu el baştan başlayacak.',
  reconnectingLobbyBody: 'Arkadaşının telefonu yanıt verince devam edeceksiniz.',
  reconnectingBetweenBody: 'Skorun güvende. Arkadaşının telefonu yanıt verince devam edeceksiniz.',
  gaveUp: 'Yeniden bağlanılamadı',
  gaveUpBody: 'Telefonları yakın tut, Bluetooth açık olsun.',

  // --- simulated mode ---
  simulatedPhone: 'Sanal telefon',
  cutLink: 'Bağlantıyı kes',

  // --- why it ended; lobbyMessages.ts picks one ---
  ends: {
    left: { title: 'Oyundan ayrıldın', body: 'Bağlantı kapatıldı.' },
    peerLeft: { title: 'Arkadaşın ayrıldı', body: 'Oyundan çıktı.' },
    gameMismatch: {
      title: 'Oyun sürümleri farklı',
      body: 'Bu oyunun sürümü iki telefonda farklı. Uygulamayı iki telefonda da güncelleyip tekrar dene.',
    },
    desync: {
      title: 'Oyunun senkronu bozuldu',
      body: 'Oyun iki telefonda farklı ilerlediği için durduruldu. Devam etmek için yeni bir oyun başlat.',
    },
    badMessage: {
      title: 'Bağlantı sorunu',
      body: 'Bu uygulama, arkadaşının telefonundan gelen bir mesajı anlayamadı. İki telefonda da uygulamanın son sürümü olsun.',
    },
    sendFailed: { title: 'Bağlantı sorunu', body: 'Bağlantı oyuna yetişemedi. Devam etmek için yeniden bağlan.' },
    updateMine: {
      title: 'Güncelleme gerekiyor',
      body: 'Arkadaşında uygulamanın daha yeni bir sürümü var. Birlikte oynamak için bu telefondaki uygulamayı güncelle.',
    },
    updateTheirs: {
      title: 'Güncelleme gerekiyor',
      body: 'Arkadaşının uygulaması güncel değil. Güncellemesini söyle, sonra yeniden bağlan.',
    },
    bothHost: { title: 'Bağlanılamadı', body: 'İki telefon da oyun kurmaya çalıştı. Biriniz kursun, diğeriniz katılsın.' },
    incompatible: {
      title: 'Bağlanılamadı',
      body: 'Karşıdaki cihazda bu oyunun uyumlu bir sürümü yok. Uygulamayı iki telefonda da güncelleyip tekrar dene.',
    },
    noAnswer: { title: 'Bağlanılamadı', body: 'Arkadaşının telefonu yanıt vermedi. Telefonları yakın tutup tekrar dene.' },
    linkLost: { title: 'Bağlantı koptu', body: 'Bluetooth bağlantısı kesildi. Telefonları yakın tutup yeniden bağlan.' },

    roomLeft: { title: 'Oyundan ayrıldın', body: 'Tekrar oynamak için biriniz oyun kursun, diğeriniz katılsın.' },
    roomPeerLeft: { title: 'Arkadaşın ayrıldı', body: 'Tekrar oynamak için biriniz oyun kursun, diğeriniz katılsın.' },
    wrongHost: {
      title: 'Bu başka bir oyun',
      body: 'Arkadaşını listeden yeniden seç ya da onun ekranındaki QR kodunu okut.',
    },
    hostBusy: { title: 'Bu oyun dolu', body: 'Arkadaşın şu an başka biriyle oynuyor. Oyunları bitince tekrar dene.' },
  },

  // --- the radio says no, while hosting or joining ---
  problems: {
    notFound: {
      title: 'Arkadaşın bulunamadı',
      body: 'Arkadaşına söyle, oyun kodu ekranda açık kalsın, telefonu da görünür olsun. Telefonları yakın tutup tekrar dene.',
    },
    bluetoothOff: { title: 'Bluetooth kapalı', body: "Bluetooth'u açıp tekrar dene." },
    permissionDenied: {
      title: 'İzin gerekiyor',
      body: 'Telefonlar bağlanabilsin diye yakındaki cihazlara erişim izni ver, sonra tekrar dene.',
    },
    unsupported: {
      title: 'Bu telefon bunu desteklemiyor',
      body: 'Rolleri değişin: oyunu sen kurduysan bu kez arkadaşın kursun, katılmaya çalıştıysan sen kur.',
    },
    advertiseFailed: { title: 'Oyun kurulamadı', body: "Bluetooth'u kapatıp aç, sonra tekrar dene." },
    scanFailed: { title: 'Arama yapılamadı', body: "Bluetooth'u kapatıp aç, sonra tekrar dene." },
  },
};

const ALL: Record<Lang, Strings> = { en, tr };

export function strings(lang: Lang): Strings {
  return ALL[lang];
}

/** The app's language for the phone's language tags, most wanted first. Only the first counts. */
export function pickLang(tags: readonly string[]): Lang {
  return tags[0]?.split('-')[0]!.toLowerCase() === 'tr' ? 'tr' : 'en';
}
