'use strict';
// Every fixed code a PiRaiders page can receive, with the one plain sentence it
// shows. A page never shows a code: one without a sentence gets GENERAL, and
// tests/piraiders-words.test.cjs fails when a code the PC can answer has none.
// Loaded by the pages and by that test.
(root => {
  const RESTART = 'Use Restart on the PiRaiders icon by the clock.';
  const restart = 'use Restart on the PiRaiders icon by the clock.';
  const DRIVE = 'Check that Google Drive for desktop is running and signed in.';
  const each = (codes, sentence) => Object.fromEntries(codes.map(code => [code, sentence]));

  // What a press on a page answers.
  const COMMAND = {
    CLEAR_OUT_LOCAL_ONLY: 'Files can only be deleted at the PC they are on, so do this there.',
    CLEAR_OUT_NO_SCHEDULE: 'Nothing can be deleted now, because this PC has not read the Scheduler’s newest schedule. ' + DRIVE,
    CLEAR_OUT_GAME_NEAR: 'A game is on or starts within the hour. Do this once it has ended.',
    CLEAR_OUT_IN_USE: 'Something is on or ready to go on. Press Stop on Game Day first.',
    CLEAR_OUT_MARKS_UNKNOWN: 'Nothing can be deleted now, because this PC can’t read which files are marked to stay. ' + DRIVE,
    CLEAR_OUT_LOADING: 'This PC is still copying media for a game. Try again once that is done.',
    CLEAR_OUT_BUSY: 'Files are being deleted now. Wait until that is done.',
    CLEAR_OUT_FAILED: 'The files on this PC could not be read. PiRaiders tries again by itself.',
    FIREWALL_LOCAL_ONLY: 'Windows asks for an administrator on the PC that runs PiRaiders, so do this there.',
    FIREWALL_GAME_ON: 'A game is on. Do this once it has ended.',
    FIREWALL_ASKING: 'Windows is already asking on this PC. Look for its window, or its icon on the taskbar.',
    FIREWALL_DECLINED: 'Nothing was changed, because the administrator question was not answered with Yes. On a school PC, ask the district’s IT.',
    FIREWALL_FAILED: 'Windows Firewall could not be changed. Try again; if this stays, copy a report.',
    BUSY: 'PiRaiders is still finishing the last step. What is on now stays. Try again in a moment.',
    WINDOW_ACTIVE: 'A game is on now, so nothing was changed. Its playback buttons keep working.',
    STALE_SELECTION: 'The game changed on this PC meanwhile. Look at it again, then press again.',
    STALE_CANDIDATE: 'The prepared event changed. Look at it again before activating it.',
    CANDIDATE_CLOSED: 'The prepared event is closed. Prepare it again.',
    CATALOG_INVALID: 'This PC’s event settings could not be read. Correct them, then refresh the event list.',
    ...each(['PREPARE_FAILED', 'RUNTIME_INVALID', 'INVALID_SNAPSHOT', 'PREPARE_TIMEOUT'], 'The media could not be prepared. What was accepted last is kept. Check the media, then try again.'),
    RESOLVER_FAILED: 'The updated media could not be prepared. What was accepted last is kept.',
    RESOLVER_TIMEOUT: 'The media was not ready in time. Look at Health, then try again.',
    ...each(['CLOSE_FAILED', 'CONSOLE_CLOSE_FAILED', 'EVENT_CLOSE_FAILED', 'SESSION_CLOSE_FAILED'], 'The last game could not be closed, so another can’t start yet. When no game is on, ' + restart),
    ...each(['START_FAILED', 'EVENT_START_FAILED', 'EVENT_BOOTSTRAP_FAILED'], 'It could not start. Look at Health, then try again.'),
    CONTROL_INHIBITED: 'Playback works only during the game’s window, once its graphics are ready.',
    STOP_INCOMPLETE: 'Not every output confirmed black. Press Stop again and look at each display.',
    ...each(['NOT_READY', 'OUTPUT_OFF'], 'The game’s graphics are not ready yet. Wait a moment, then try again.'),
    OUTPUT_STARTING: 'The output was still starting, so this press did nothing. Wait a moment, then press again.',
    SWITCHER_LISTEN_FAILED: 'PiRaiders could not listen for the switcher, so the game could not start. Another program may use its port, like a bench test that is still running, or the address in this PC’s setup is not this PC’s own.',
    SWITCHER_NOT_LISTED: 'That button was changed meanwhile, so it was not pressed. Reload this page.',
    SWITCHER_FILE_CHANGED: 'The switcher’s settings were changed in this PC’s setup file since PiRaiders started, so nothing was saved. Quit PiRaiders and open it again to use those, then change them here.',
    SWITCHER_ADDRESS: 'Type the switcher’s own address in numbers, like 192.168.1.50. Put a comma between two. Nothing was saved.',
    SWITCHER_LOCAL_ONLY: 'The switcher’s address can only be changed on the PiRaiders PC itself. Nothing was saved.',
    SWITCHER_EMPTY: 'Keep at least one button in the table. Nothing was saved.',
    SWITCHER_FULL: 'The table holds 64 buttons at most. Nothing was saved.',
    SWITCHER_NUMBER: 'A button number is a whole number from 0 to 65535. Nothing was saved.',
    SWITCHER_TWICE: 'Each number can do one thing only. Change the number that is there twice. Nothing was saved.',
    SWITCHER_ITEM: 'Type the name of the item this button plays, as Game Day shows it. Nothing was saved.',
    SWITCHER_ADDRESS_NOT_SAVED: 'The switcher’s address could not be saved on this PC. Nothing changed. Try again.',
    SWITCHER_NOT_SAVED: 'The buttons could not be saved on this PC. Nothing changed. Try again.',
    SWITCHER_UNAVAILABLE: 'The switcher’s buttons could not be read on this PC.',
    OUTPUT_EMPTY: 'Nothing is lined up on that output.',
    REHEARSAL_GAME_NEAR: 'A game is on, is ready to start, or starts within a few minutes, so there is no rehearsal now.',
    MATCHUP_SCHOOL_UNKNOWN: 'That school is no longer on this PC. Choose another one.',
    OUTPUTS_IN_USE: 'The outputs are in use. Add the graphic when no game or rehearsal is on. Nothing was added.',
    GRAPHIC_TOO_LARGE: 'This file is larger than 40 MB. Export the graphic with smaller pictures. Nothing was added.',
    GRAPHIC_NOT_MATCHUP: 'This graphic does not show two schools, so there is no matchup to try with it. Nothing was added.',
    GRAPHIC_REFUSED: 'This file is not a graphic PiRaiders can play. Choose the .ograf.zip file as it was exported. Nothing was added.',
    GRAPHIC_NOT_SAVED: 'The graphic could not be saved on this PC. Free some space on its disk, then try again.',
    GRAPHIC_LOCAL_ONLY: 'Add a graphic on the PC that runs PiRaiders. Nothing was added.',
    PLAY_RECORD_UNREADABLE: 'What played could not be read on this PC. PiRaiders tries again by itself.',
    ITEM_NOT_IN_GAME: 'The game that is on has no item with that name, so nothing changed. Check the name on Game Day.',
    DELAY_ON: 'The weather delay is on this output, so nothing else was played. Take it down first.',
    DELAY_NOT_EVERYWHERE: 'The weather delay did not reach every output. Look at each display, then press again.',
    NOT_PLAYING: 'Nothing is playing. Press Play on an item first.',
    CLOSED: 'PiRaiders is closing or has closed. Open it again from its icon.',
    AUTH_REQUIRED: 'You are signed out. Sign in, then open this page again.',
    ...each(['CSRF_DENIED', 'SESSION_UNAVAILABLE'], 'This page is too old to send anything. Reload it.'),
    AUTH_POLICY_REQUIRED: 'PiRaiders needs a username and password set first. Set them in SPX settings, then reload this page.',
    ...each(['REQUEST_DENIED', 'ORIGIN_DENIED', 'FETCH_DENIED', 'LOCAL_ONLY', 'SOCKET_REFUSED'], 'This request was refused. Open Game Day from the PiRaiders icon on this PC.'),
    NO_RESPONSE: 'PiRaiders did not confirm it. Look at what is on now before you press again.',
    CONNECTION_LOST: 'The connection to PiRaiders was lost. This page shows what it knew last.',
    ADMISSION_DENIED: 'This PC no longer accepts that event. Nothing new was started. Prepare it again.',
    EVENT_NOT_DEAD: 'This game’s graphics are running or starting again. Nothing was ended.',
    GRAPHIC_NOT_READY: 'This graphic is not ready on this PC, so nothing was changed.',
    GRAPHIC_FIELD_UNKNOWN: 'This graphic changed on this PC meanwhile. Look at it again, then press Update.',
    GRAPHIC_TEXT_REFUSED: 'Those words can’t be used here. Leave out < > \\, web addresses and file names. A color looks like #1A2B3C.',
    GRAPHIC_NOT_SAVED: 'What you typed could not be saved on this PC. Nothing changed. Press Update again.',
    ON_AIR: 'It is on an output now. Stop it first, then try again.',
    LINEUP_START_FAILED: 'The new lineup could not start, so this game is off now. If it is not back in a minute, press Start NDI output now in Settings › NDI outputs.',
    OUTPUT_NOT_STOPPED: 'That output is running or starting again by itself. Nothing was changed.',
    LINEUP_EMPTY: 'Nothing of this game is on an output. Put at least one item on an output first.',
    ...each(['MOVE_NOT_SAVED', 'MOVES_READ_FAILED', 'MOVES_UNAVAILABLE', 'MOVES_FULL'], 'The move could not be saved on this PC. Nothing changed. Try again.'),
    ...each(['OUTPUT_MODE_NOT_SAVED', 'OUTPUT_MODE_UNAVAILABLE'], 'Your choice could not be saved on this PC. Nothing changed. Try again.'),
    ...each(['RENDER_FAILED', 'RENDER_TIMEOUT', 'PRESENTATION_FAILED', 'STALE_SESSION'], 'The picture could not be drawn. Look at the output, then try again.'),
    GRAPHIC_TOO_SLOW: 'This PC is too slow for this graphic, so it was taken off again. What was on before is back.',
    GRAPHIC_NO_STANDINGS: 'The Scheduler took this graphic’s standings back, so it can’t play. What was on before is still on. Type the standings on Game Day.',
    GRAPHIC_NEEDS_STANDINGS: 'This graphic can’t go without its standings, so nothing was changed. Type them, or take the graphic off its output.',
    VIDEO_NOT_PLAYED: 'This video did not start, so what was on before is still on. Press Play again; if this stays, ' + restart,
    GRAPHIC_NEEDS_3D: 'This graphic is in 3D, and this PC can’t draw 3D on its outputs now, so it can’t play. What was on before is still on.',
    ...each(['SERVICE_FAULT', 'TRANSPORT_FAULT', 'CONSOLE_FAULT', 'LISTENER_FAILED', 'SEQUENCE_LIMIT', 'HANDLER_FAILED', 'HANDLER_TIMEOUT', 'DISPATCH_FAILED', 'COMMAND_FAILED', 'FAULTED'], 'Part of this output stopped working. It starts again by itself; if this stays, ' + restart),
    CANCELLED: 'That step was stopped before it finished.',
    CLOCK_INVALID: 'This PC’s clock could not be read. Check its date and time.',
    ...each(['STATE_UNAVAILABLE', 'OPERATION_FAILED', 'APP_CONFIG_INVALID', 'SOURCE_PLAYBACK_NOT_READY', 'SELECTION_LIMIT'], 'PiRaiders could not answer. ' + RESTART),
    ...each(['INVALID_REQUEST', 'INVALID_JSON', 'JSON_REQUIRED', 'METHOD_NOT_ALLOWED', 'NOT_FOUND'], 'This page and PiRaiders do not match. Reload the page.')
  };
  // A PC that takes its games from the Scheduler: a few answers mean something more specific.
  // A graphic of a game, and the Scheduler's lineup of them.
  const GRAPHIC = {
    GRAPHIC_ARRIVING: 'This graphic is still being copied to this PC. It loads by itself while no game is on.',
    GRAPHIC_NO_STANDINGS: 'The Scheduler sent no standings for this graphic, so it can’t play yet. Type them here, or enter the winners in the Scheduler before the game.',
    GRAPHIC_MISSING: 'The Scheduler has no file for this graphic. Add it again in the Scheduler.',
    GRAPHIC_REFUSED: 'This graphic did not pass this PC’s checks, so it can’t play. Export it again, then add it again in the Scheduler.',
    GRAPHIC_FIELD_UNKNOWN: 'This graphic asks for something PiRaiders does not fill in, so it can’t play. Correct it in its editor, then add it again in the Scheduler.',
    GRAPHIC_SAME_VERSION: 'Another graphic on this PC has the same name and version. Give this one a new version, then add it again in the Scheduler.',
    GRAPHIC_NOT_SAVED: 'This graphic could not be saved on this PC. Free some space on its disk; it tries again by itself.'
  };
  const GRAPHIC_GENERAL = 'This graphic can’t play on this PC now.';
  // A video of a game.
  const VIDEO = {
    VIDEO_ARRIVING: 'This video is still being copied to this PC. It loads by itself while no game is on.',
    VIDEO_MISSING: 'The Scheduler can’t open this video’s file. Look at it in Google Drive, then add it again in the Scheduler.',
    VIDEO_KIND: 'This PC does not play this kind of video. Export it as an MP4 (H.264), then add it again in the Scheduler.',
    VIDEO_HDR: 'This is an HDR or 10-bit video, and its colors could be wrong on the display. Export it as a normal (SDR, 8-bit) MP4, then add it again in the Scheduler.',
    VIDEO_DAMAGED: 'This video’s file is damaged or cut off. Export it again, then add it again in the Scheduler.',
    VIDEO_NO_PICTURE: 'This file has sound but no picture, so it can’t play on an output.',
    VIDEO_TURNED: 'This video was filmed with the camera turned, and would play on its side. Export it upright, then add it again in the Scheduler.',
    VIDEO_TOO_LARGE: 'This video’s picture is larger than 1920 by 1080. Export it at 1080p, then add it again in the Scheduler.',
    VIDEO_TOO_FAST: 'This video has more than 60 pictures a second. Export it at 60 or fewer, then add it again in the Scheduler.',
    VIDEO_TOO_LONG: 'This video is longer than 4 hours, so it can’t play here.',
    VIDEO_OVER_LIMIT: 'The Scheduler’s videos are too large together, so this one was left out. Take a video off a coming game in the Scheduler.',
    VIDEO_NO_ROOM: 'This PC’s disk has no room for this video. Free some space; it tries again by itself.',
    VIDEO_NOT_SAVED: 'This video could not be saved on this PC. Look at its disk; it tries again by itself.'
  };
  const VIDEO_GENERAL = 'This video can’t play on this PC now.';
  const VIDEO_END = { black: 'Its output goes black when it is over.', hold: 'Its last picture stays when it is over.', loop: 'It starts again by itself until something else is pressed.' };
  const GRAPHICS = {
    GRAPHICS_CHANGE_WAITS: 'The Scheduler changed this game’s graphics. The change comes in when the game is over.',
    GRAPHICS_TOO_LARGE: 'The Scheduler left some of this game’s graphics out, because together they are too large.',
    GRAPHICS_STATE_UNREADABLE: 'This PC could not read its own list of graphics. It tries again by itself.',
    ...each(['GRAPHICS_CATALOG_UNREADABLE', 'GRAPHICS_OTHER_FEED'], 'The Scheduler’s list of graphics could not be used. What this PC had before stays, and it tries again by itself.'),
    GRAPHICS_SCHEMA_MISMATCH: 'This PC’s own rules for graphics could not be read. ' + RESTART,
    GRAPHICS_NOT_SAVED: 'The newest graphics are in use, but this PC could not save its list of them. Free some space on its disk.',
    VIDEOS_CHANGE_WAITS: 'The Scheduler changed this game’s videos. The change comes in when the game is over.',
    VIDEOS_STATE_UNREADABLE: 'This PC could not read its own list of videos. It tries again by itself.',
    VIDEOS_SCHEMA_MISMATCH: 'This PC’s own rules for videos could not be read. ' + RESTART,
    VIDEOS_NOT_SAVED: 'The newest videos are in use, but this PC could not save its list of them. Free some space on its disk.',
    ...each(['VIDEOS_CATALOG_UNREADABLE', 'VIDEOS_OTHER_FEED', 'VIDEOS_SEQUENCE_REFUSED', 'VIDEOS_FILE_INVALID'], 'The Scheduler’s list of videos could not be used. What this PC had before stays, and it tries again by itself.'),
    ...each(['GRAPHICS_SEQUENCE_REFUSED', 'GRAPHICS_FILE_INVALID', 'GRAPHICS_LINEUP_INVALID', 'GRAPHICS_POINTER_INVALID', 'GRAPHICS_LINEUP_UNREADABLE'], 'The newest graphics of this game could not be used. What this PC had before stays. Publish the game again from the Scheduler.')
  };
  const GRAPHICS_GENERAL = 'This game’s graphics could not be checked. What this PC had before stays.';
  const COMMAND_SOURCE = {
    BUSY: 'This PC is still starting or closing playback. The current content stays; press Start again when it finishes.',
    WINDOW_ACTIVE: 'A game’s production window is on now, so nothing new was started. Its playback controls remain available; Start works again after it ends.',
    STALE_SELECTION: 'Playback changed on this PC meanwhile. Nothing new was started; check Playback, then press Start again.',
    CATALOG_INVALID: 'That media is no longer accepted on this PC. Nothing was started. The Scheduler’s current media loads by itself; press Start again when its game shows Ready.',
    PREPARE_FAILED: 'This media could not be read from this PC’s copy. Nothing was started and the current content stays. Look at Health, then press Start again.',
    START_FAILED: 'The playback could not start. Nothing is playing from it. Look at Health, then press Start again.',
    ADMISSION_DENIED: 'This PC no longer accepts that media: the Scheduler removed or changed it. Nothing new was started. Its current media loads by itself; press Start again when its game shows Ready.'
  };
  // Why the countdown of the weather page can't be shown now, and what to do.
  const WEATHER = {
    WEATHER_CLOSED: 'The weather window is closed, so there is no countdown. Open it in Settings › Weather delay.',
    WEATHER_HANDS: 'The weather window is open for you to use. Press Use this page in Settings › Weather delay when the page is there.',
    WEATHER_STARTING: 'Reading the weather page. This takes a few seconds.',
    WEATHER_NO_CROP: 'No part of the page is chosen yet. Choose the part to show in Settings › Weather delay.',
    WEATHER_NO_COUNTDOWN: 'No running countdown is in the chosen part. That is normal when there is no delay.',
    WEATHER_SEVERAL: 'More than one countdown is in the chosen part. Choose a part with only one in Settings › Weather delay.',
    WEATHER_SIGN_IN: 'The weather page asks for a sign-in. Go back to its window in Settings › Weather delay, sign in, then press Use this page.',
    WEATHER_MOVED: 'The weather window is on another page now. Go back to it in Settings › Weather delay, open the page with the countdown, then press Use this page.',
    WEATHER_NO_ANSWER: 'The weather service does not answer. Look at this PC’s internet connection.',
    WEATHER_STUCK: 'The weather page stopped answering. PiRaiders loads it again by itself.',
    WEATHER_NO_PAGE: 'There is no web page in the weather window. Open the page with the countdown there first.',
    WEATHER_NOT_READ: 'The weather page could not be read. Try again in a moment.',
    WEATHER_NOT_OPENED: 'The weather window could not be opened. Close other windows of it, then try again.',
    WEATHER_NO_BROWSER: 'Neither Microsoft Edge nor Google Chrome was found on this PC, so the weather window can’t open.',
    WEATHER_NOT_SAVED: 'Your choice could not be saved on this PC. Nothing changed. Try again.',
    WEATHER_PICTURE_OLD: 'The countdown changed while you pressed, so nothing was put on. Look at it again, then press again.',
    WEATHER_LOCAL_ONLY: 'Do this on the stadium PC itself.',
    WEATHER_UNAVAILABLE: 'The weather delay is not ready. Restart PiRaiders if this stays.'
  };
  const WEATHER_GENERAL = 'The weather page can’t be shown now. PiRaiders tries again by itself.';
  // What a switcher button does.
  const SWITCHER = { launch: 'Play', next: 'Next', previous: 'Previous', stop: 'Stop', auto: 'Auto', manual: 'Manual', 'toggle-auto': 'Auto on or off', reload: 'Get newest pictures' };
  const heard = (button, time) => 'GPI ' + button.gpi + ' at ' + time + '.' + (button.worked === true ? '' : button.listed === false ? ' It is not in the table in Settings › Switcher, so it did nothing.' : typeof button.why === 'string' && Object.hasOwn(COMMAND, button.why) ? ' ' + COMMAND[button.why] : button.missing === true ? ' It did nothing, because the game that is on has no item with that button’s name.' : ' It did nothing, because the game was not ready for it.');
  // Putting the test pattern on one output.
  const COMMAND_PATTERN = {
    ON_AIR: 'Something plays on this output now, so the test pattern was not shown. Stop it first, then press again.',
    NOT_READY: 'This output is not ready yet, or its game’s time is over. Wait a moment, then press again.',
    OUTPUT_EMPTY: 'Nothing in this game plays on this output, so it sends nothing.'
  };
  // Starting one stopped output again.
  const COMMAND_RESTART = {
    BUSY: 'PiRaiders is busy with another step. Wait a moment, then start this output again.',
    NOT_READY: 'The game’s time is over or it is closing, so this output can’t start again.',
    STALE_SELECTION: 'The game changed on this PC meanwhile. Look at it again before you start this output.',
    PREPARE_FAILED: 'This output’s media could not be read from this PC, so it is still off. Look at Health, then try again.',
    START_FAILED: 'This output could not start, so it is still off. Try again.',
    CLOSE_FAILED: 'What was left of this output could not be closed, so it did not start again. Look at its display, then try again.',
    ADMISSION_DENIED: 'The Scheduler removed or changed some of this output’s media, so it did not start again.'
  };
  // Reading the Scheduler's list of games.
  const SOURCE = {
    SOURCE_UNAVAILABLE: 'The Scheduler’s folder could not be reached. ' + DRIVE,
    SOURCE_ROOT_MISMATCH: 'The Scheduler’s folder is not the one this PC was set up with. Nothing was read. Check this PC’s setup.',
    CATALOG_REVISION_STALE: 'The Scheduler’s list changed since this page read it. Check again to see the current games.',
    CATALOG_UNAVAILABLE: 'The Scheduler’s list of games is not available right now. Check again to read it.',
    BUSY: 'The Scheduler’s folder is being read. Try again in a moment.',
    SOURCE_SERVICE_CLOSED: 'PiRaiders is closing or has closed. Open it again from its icon.',
    CONNECTION_LOST: 'No answer from PiRaiders. The list was not changed; check again when the connection returns.'
  };
  const SOURCE_GENERAL = 'The Scheduler’s list of games could not be read. Check again; if this stays, look at Health.';

  // The icon by the clock says ready, working or needs you; Health leads with the same.
  const TRAY = {
    APP_STOPPED: 'Part of PiRaiders stopped and could not start again. ' + RESTART,
    APP_STATE_UNKNOWN: 'PiRaiders could not tell its own state. ' + RESTART,
    DIAGNOSTICS_UNAVAILABLE: 'This PC’s states could not be read. Check again; if this stays, ' + restart,
    STATE_UNKNOWN: 'Something on this PC answered in a way PiRaiders does not know. Read the lines on this page.',
    EXCHANGE_FOLDER_UNREACHABLE: 'This PC cannot reach the Scheduler’s folder. ' + DRIVE,
    EXCHANGE_FOLDER_MISMATCH: 'The Scheduler’s folder is not the one this PC was set up with. Check this PC’s setup.',
    CATALOG_UNAVAILABLE: 'No list of games from the Scheduler could be read. Check that Google Drive for desktop is running; this PC tries again by itself.',
    CATALOG_EVENTS_SET_ASIDE: 'The Scheduler’s list had a game this PC could not read, so that game was set aside. Publish it again from the Scheduler.',
    APPROVALS_UNREADABLE: 'This PC’s own list of accepted media could not be read. ' + RESTART,
    SOFTWARE_RENDERER_FAILED: 'The graphics could not be set up to draw without a graphics card. ' + RESTART,
    OUTPUT_STOPPED: 'An output stopped and can’t start again by itself. Look at its display, then start it again on Game Day.',
    RENDERER_STOPPED: 'The graphics for the game on now stopped and could not start again. End that game on Game Day, then start it again in Settings › NDI outputs.',
    CLEANUP_FAILED: 'A game that ended could not be closed on this PC. When no game is on, ' + restart,
    GAME_TO_CHOOSE: 'More than one game is on now, so none was started and every output is off. Choose the game on Game Day.',
    GAME_NOT_STARTED: 'A game’s time has begun, but its outputs could not turn on. It is tried again by itself. If this stays, press Start NDI output now in Settings › NDI outputs.',
    PREPARATION_REFUSED: 'A game’s media could not be set up on this PC. Start that game again in Settings › NDI outputs.',
    MEDIA_COULD_NOT_LOAD: 'Some media could not be loaded onto this PC. Each game on Game Day says why.',
    LOADING_FAILED: 'Loading media onto this PC stopped. It tries again by itself; if this stays, ' + restart,
    APP_STARTING: 'PiRaiders is starting. Nothing to do.',
    APP_RESTARTING: 'PiRaiders is starting part of itself again. Nothing to do.',
    APP_CLOSING: 'PiRaiders is closing.',
    CATALOG_NOT_READ: 'PiRaiders has just started and is reading the Scheduler’s list of games. Nothing to do.',
    APPROVALS_NOT_READ: 'This PC has not read its own list of accepted media yet. Nothing to do; it reads it by itself.',
    PREPARING: 'A game’s media is being set up on this PC. Nothing to do.',
    CLEANING_UP: 'A game that ended is being closed on this PC. Nothing to do.',
    NDI_SENDER_STARTING: 'This PC’s NDI output is starting. Nothing to do.',
    RENDERER_WAITING: 'The graphics of the game on now are starting. Nothing to do.',
    MEDIA_LOADING: 'Media is loading onto this PC. Nothing to do.',
    READY: 'This PC’s own checks are fine.'
  };
  const TRAY_HEAD = { ready: 'Nothing needs you.', working: 'Working.', 'needs-you': 'Needs you.' };
  const TRAY_OF = { READY: 'ready' };
  for (const code of ['APP_STARTING', 'APP_RESTARTING', 'APP_CLOSING', 'CATALOG_NOT_READ', 'APPROVALS_NOT_READ', 'PREPARING', 'CLEANING_UP', 'NDI_SENDER_STARTING', 'RENDERER_WAITING', 'MEDIA_LOADING']) TRAY_OF[code] = 'working';
  for (const code of Object.keys(TRAY)) if (!TRAY_OF[code]) TRAY_OF[code] = 'needs-you';

  // Health › Scheduler: [pill, tone, sentence], from the folder, then the list, then this PC's own list.
  const SCHEDULER = {
    'exchangeFolder unreachable': ['Not heard', 'bad', 'This PC cannot reach the Scheduler’s folder. ' + DRIVE],
    'exchangeFolder mismatch': ['Not heard', 'bad', 'The Scheduler’s folder is not the one this PC was set up with. Check this PC’s setup.'],
    'catalogSequence unavailable': ['Not heard', 'bad', 'No list of games from the Scheduler could be read yet. This PC tries again by itself.'],
    'catalogSequence not-read': ['Reading', 'wait', 'PiRaiders has just started and is reading the Scheduler’s list of games. Nothing to do.'],
    'approvals unreadable': ['Needs you', 'bad', 'This PC’s own list of accepted media could not be read. ' + RESTART],
    'approvals not-read': ['Reading', 'wait', 'This PC is reading its own list of accepted media. Nothing to do.'],
    heard: ['Heard', 'good', 'This PC reads the Scheduler’s list of games. Nothing to do.'],
    'not-used': ['Not used', '', 'This PC plays its own events. The Scheduler is not set up here.'],
    unknown: ['Not known', 'bad', 'PiRaiders could not tell whether the Scheduler is heard. Check again; if this stays, ' + restart]
  };
  // A game's media, from this PC's own loading.
  const GAME = { READY: 'Ready', LOADING: 'Loading', WAITING: 'Waiting for the Scheduler', COULD_NOT_LOAD: 'Could not load', NO_MEDIA: 'No media assigned', FINISHED: 'Finished' };
  const LOADING_WHY = {
    HELD_IN_GAME: 'This game is on now. A change to its media loads after it ends, or now if Send now is pressed in the Scheduler.',
    LOAD_PAUSED: 'Waits until the game on now ends.',
    PLAYBACK_OPEN: 'Waits while playback is open on this PC.',
    // Sent now, but its own playback is open: what plays is never replaced.
    MEDIA_ON_OUTPUT: 'Sent now. The new version waits until this media’s playback on this PC is closed.'
  };
  const WAITING_WHY = {
    MEDIA_INCOMPLETE: 'The Scheduler has not finished this game’s media yet.',
    MEDIA_EMPTY: 'The Scheduler has not put anything in this game’s media yet.',
    WINDOW_NOT_DEFINED: 'The Scheduler has not set this game’s times yet.',
    EVENT_INELIGIBLE: 'The Scheduler marks this game as not playing.',
    GRAPHIC_NO_STANDINGS: 'Its graphic has no standings yet. Type them on Game Day, or enter the winners in the Scheduler.'
  };
  const COULD_NOT_LOAD_WHY = {
    'file-missing': 'A picture or video for this game is not in the Scheduler’s folder on this PC yet. Google Drive may still be copying it; this PC tries again by itself.',
    'storage-full': 'This PC’s disk is full, so this game’s media could not be saved. Free some space; this PC tries again by itself.',
    'file-changed': 'A picture changed while this PC copied it, or does not match what the Scheduler sent. Google Drive may still be copying it; this PC tries again by itself.',
    'picture-unreadable': 'A picture for this game could not be opened: the file is damaged or is not a PNG or JPEG. Replace it in the Scheduler.',
    'video-unplayable': 'This PC can’t play a video of this game. Choose it on Game Day to see why.',
    'too-large': 'This game’s media is more than this PC loads: too many pictures, or pictures too big. Make it smaller in the Scheduler.',
    'too-slow': 'Loading this game’s media took too long. This PC tries again by itself.',
    'checks-failed': 'The Scheduler’s files for this game did not pass this PC’s checks. Publish it again from the Scheduler.',
    other: 'This PC could not load some of its media. It tries again by itself.'
  };
  const CASPAR = { 'bundle gpu': 'Drawn by this PC’s graphics card. Nothing to do.', 'bundle software': 'Drawn in software, without a graphics card. Nothing to do.',
    'machine-file software': 'Drawn in software by this PC’s own Caspar. Nothing to do.', 'machine-file unknown': 'Drawn by this PC’s own Caspar. Nothing to do.' };
  // One output on Game Day: what it shows, then three separate facts, never one "all good".
  const OUTPUT = { showing: ['On the output', 'on'], here: ['Plays on this page', 'wait'], pattern: ['Test pattern', 'wait'], delay: ['Weather delay', 'on'], black: ['Black', ''], faulted: ['May show anything', 'bad'], off: ['Not sending', ''] };
  const VIDEO_OFF = 'Video output is turned off in this PC’s setup file, so nothing goes to a display: what you play shows on Game Day only.';
  const NDI = { off: ['Video output is off', 'wait'], sending: ['NDI sending', 'good'], 'not-sending': ['NDI not sending', 'wait'] };
  // Nothing on this PC looks for its outputs on the network yet, so an unchecked one says nothing.
  const NETWORK = { seen: ['Seen on the network', 'good'], 'not-seen': ['Not seen on the network', 'wait'] };
  const BOARD = { 'not-confirmed': ['Display not confirmed', ''] };
  // How the outputs turn on, and why they are on or not.
  const OUTPUT_MODE = {
    ON: 'NDI output is on for the game on now.',
    REHEARSAL: 'A rehearsal is on. NDI output turns off by itself when it is over.',
    WAITING: 'NDI output turns on by itself when the next game’s window opens.',
    MANUAL: 'NDI output turns on only when you press Start NDI output now.',
    LEFT_TO_OPERATOR: 'You ended this game’s output, so it stays off. Press Start NDI output now to turn it on again.',
    SEVERAL_TO_CHOOSE: 'More than one game is on now. Choose which one to start.',
    BUSY: 'NDI output is being changed now. Nothing to do.',
    ...each(['CATALOG_UNREADABLE', 'OUTPUT_OPENER_FAILED'], 'This PC could not read its games, so it could not turn NDI output on. It tries again by itself.'),
    OUTPUT_MODE_UNREADABLE: 'Your choice could not be read on this PC, so NDI output stays as it is. Choose again.'
  };
  const REPORT = {
    REPORT_INSTALLATION_INVALID: 'the reports folder does not belong to this PC. Set this PC up again with the folder the Scheduler made for it, then restart PiRaiders.',
    REPORT_FOLDER_UNAVAILABLE: 'the reports folder cannot be reached. ' + DRIVE,
    REPORT_STORAGE_FULL: 'this PC’s disk is full. Free some space; the next report is written by itself.',
    REPORT_STATE_IO_FAILED: 'this PC cannot save its own report file. Check that this Windows account can write to PiRaiders’ folders.',
    REPORT_WRITER_CLOSED: 'PiRaiders is closing. Open it again from its icon.',
    REPORT_WRITE_FAILED: 'the last report could not be copied into the reports folder. ' + DRIVE,
    ...each(['REPORT_COUNTER_EXHAUSTED', 'REPORT_COUNTER_INVALID', 'REPORT_NAME_TAKEN', 'REPORT_CUT_OFF_LEFT'], 'its count of reports no longer fits the folder. Press Pair again… with a new code from the Scheduler.'),
    ...each(['REPORT_INVALID', 'REPORT_SCHEMA_MISMATCH', 'REPORT_SCHEMA_UNAVAILABLE', 'REPORT_TIME_INVALID', 'REPORT_TOO_LARGE', 'REPORT_NO_BOARD_LIST'], 'the last report was not complete, so it was not written. The next one is written by itself.'),
    REPORT_NOT_STARTED: 'no report has been written since PiRaiders started. The next one is written by itself.'
  };
  const REPORT_GENERAL = 'the last report was not written. The next one is tried by itself.';
  const CODE_REFUSED = 'That code was not accepted. Check it against the Scheduler’s Pair… window for this PC, or press Pair again… there for a new one.';
  const PAIR = {
    ...each(['REPORT_PAIRING_CODE_INVALID', 'INVALID_REQUEST'], CODE_REFUSED),
    REPORT_PAIRING_KEY_NEEDED: 'This code is from an older Scheduler. Type the key number shown with it too, like k1.',
    REPORT_PAIRING_CODE_OTHER: 'That code is for another playback system than the one this PC is set up as. Use the code from this PC’s own row in the Scheduler. If this PC was set up as the wrong one, run Setup-PiRaiders again and choose the right one.',
    REPORT_NOT_SET_UP: 'This PC is not set up as a playback system yet. Run Setup-PiRaiders again and choose it there.',
    REPORT_WRITER_CLOSED: 'PiRaiders is closing. Open it again from its icon, then pair again.',
    REPORT_PAIR_LOCAL_ONLY: 'Pair on the stadium PC itself.',
    REPORT_PAIRING_FAILED: 'The pairing was not saved. Nothing changed; try again.'
  };
  const KEPT = 'The new version did not pass this PC’s checks, so it was not installed. PiRaiders keeps running the version it has.';
  const LATER = 'The update could not be finished now. PiRaiders keeps running the version it has and tries again by itself.';
  const UPDATE = {
    UPDATE_WAIT_GAME_ON: 'A game is on. PiRaiders updates after it ends.',
    UPDATE_NONE: 'No new version is waiting. PiRaiders is up to date.',
    UPDATE_NOW_WAITING: 'Still checking the update. Press Update now again in a minute to see where it is.',
    UPDATE_WAIT_ON_OUTPUT: 'Something is on the output. Press Update now again once it ends.',
    UPDATE_WAIT_LOADING: 'Media is loading. Press Update now again once it finishes.',
    UPDATE_WAIT_COPYING: 'A media file is being copied. Press Update now again once it finishes.',
    UPDATE_WAIT_COURIER_PASS: 'The courier is copying files. Press Update now again once it finishes.',
    UPDATE_RESTARTING: 'PiRaiders is already restarting into the new version.',
    UPDATE_GOING_BACK: 'PiRaiders is going back to the version it ran before. It restarts by itself.',
    UPDATE_NOT_RUNNING: 'Updates are not running on this PC.',
    UPDATE_NOW_LOCAL_ONLY: 'Update on the stadium PC itself.',
    UPDATE_ASK_GAME_SOON: 'A game starts within 2 hours.',
    UPDATE_WAIT_GAME_SOON: 'A game starts soon. PiRaiders updates after it ends.',
    ...each(['UPDATE_WAIT_NIGHT', 'UPDATE_WAIT_INSTALLED_TONIGHT'], 'The new version installs tonight.'),
    UPDATE_WAIT_GAMES_UNKNOWN: 'PiRaiders could not tell whether a game is on, so it waits. Look at Scheduler on Health.',
    UPDATE_WAIT_CLOCK: 'This PC’s clock could not be read. Check its date and time.',
    UPDATE_WAIT_WENT_BACK: 'The last update did not start, so PiRaiders went back to the version before. It waits for a newer one.',
    UPDATE_NOT_PAIRED: 'Updates start once this PC is paired.',
    UPDATE_OWN_VERSION_UNKNOWN: 'PiRaiders was installed by hand here. Install a release once, then updates come by themselves.',
    ...each(['UPDATE_NOT_LOOKED', 'UPDATE_READY', 'UPDATE_INSTALL', 'SWITCH_BUSY'], 'PiRaiders is still working on the update. Press Update now again in a minute.'),
    UPDATE_NO_SPACE: 'This PC’s disk is full, so the update could not be saved. Free some space; PiRaiders tries again by itself.',
    ...each(['UPDATE_FOLDER_UNREADABLE', 'UPDATE_PACK_MISSING', 'UPDATE_PART_MISSING', 'UPDATE_NOTE_MISSING'], 'The update is not in the Scheduler’s folder on this PC yet. Google Drive may still be copying it; PiRaiders tries again by itself.'),
    ...each(['UPDATE_LOOK_FAILED', 'UPDATE_LOOK_CLOSED', 'UPDATE_WAIT_RETRY', 'UPDATE_RESTART_FAILED', 'UPDATE_SWITCH_FAILED', 'UPDATE_UNPACK_FAILED', 'UPDATE_DID_NOT_START', 'UPDATE_RECORD_FAILED', 'UPDATE_INSTALLED_CHANGED', 'UPDATE_INSTALLED_UNREADABLE', 'UPDATE_MANIFEST_CHANGED', 'UPDATE_STATE_CONFLICT', 'UPDATE_QUIET_PASSED', 'UPDATE_BACK_NOT_CARRIED'], LATER),
    ...each(['UPDATE_MANIFEST_INVALID', 'UPDATE_NOTE_INVALID', 'UPDATE_NOTE_MAC', 'UPDATE_NOTE_MISMATCH', 'UPDATE_NOTE_OLD_KEY', 'UPDATE_NOTE_OTHER_MACHINE', 'UPDATE_NOTE_UNSIGNED', 'UPDATE_PACK_INVALID', 'UPDATE_PACK_MISMATCH', 'UPDATE_PACK_NOT_FOR_THIS', 'UPDATE_PART_MISMATCH', 'UPDATE_RESULT_MISMATCH', 'UPDATE_BUILD_INVALID', 'UPDATE_BUILD_MISMATCH', 'UPDATE_STATE_UNSUPPORTED'], KEPT)
  };
  const AUTOSTART = {
    on: ['On', 'good', 'PiRaiders starts when you sign in to this PC.'],
    off: ['Off', '', 'PiRaiders does not start by itself. To turn it on, run Setup-PiRaiders again and answer yes.'],
    old: ['On', 'good', 'PiRaiders starts when you sign in, in a black window. Run Setup-PiRaiders again to start it from its icon.'],
    moved: ['Off', 'wait', 'The shortcut starts an older copy of PiRaiders. Run Setup-PiRaiders again from this one.'],
    unknown: ['Not known', '', 'PiRaiders could not tell whether it starts with Windows on this PC.']
  };
  const FIREWALL = {
    ready: ['Allowed', 'good', 'Displays, the switcher and a listed computer can reach this PC. Windows does not ask again after an update.'],
    missing: ['Not set', 'wait', 'Windows may ask about Node.js or CasparCG, and again after each update. Allow PiRaiders once to stop that.'],
    changed: ['Not up to date', 'wait', 'This PC’s settings changed since PiRaiders was allowed. Allow it once more, or the switcher or another computer may not reach it.'],
    blocked: ['Blocked', 'bad', 'Windows Firewall blocks part of PiRaiders, so displays or the switcher may not reach this PC. Allow PiRaiders to fix it.'],
    shut: ['Blocked', 'bad', 'Windows is set to block every incoming connection. In Windows Security, open Firewall & network protection, choose the active network and turn that off.'],
    managed: ['Set by the district', 'wait', 'The district’s IT controls Windows Firewall on this PC. If a display or the switcher can’t reach it, ask them to allow PiRaiders.'],
    off: ['Firewall off', '', 'Windows Firewall is off on this network, so it blocks nothing.'],
    unknown: ['Not known', '', 'PiRaiders could not read Windows Firewall on this PC.']
  };
  const LOGOS = {
    ready: 'Every logo the Scheduler lists for a coming game is on this PC.',
    missing: 'Some teams in coming games have no logo on this PC.',
    missingFile: 'It looks again every 10 minutes. If one stays here, check that school’s logo in the Scheduler:',
    missingFolder: 'Its Logos folder is missing or cannot be used, so check that folder first:',
    'not-read': 'This PC has not read the Scheduler’s list of logos yet. Nothing to do; it reads it by itself.',
    off: 'Logos are not copied to this PC. To turn them on, run Setup-PiRaiders again and choose this PC’s playback system.',
    'not-used': 'This PC plays its own events, so it gets no logos from the Scheduler.',
    unknown: 'PiRaiders could not tell which logos are on this PC. ' + RESTART
  };
  const GENERAL = 'It could not be done. Look at Health, then try again.';
  const own = (table, code) => typeof code === 'string' && Object.hasOwn(table, code) ? table[code] : null;
  const say = (table, code, general = GENERAL) => own(table, code) || general;
  const updating = version => 'Updating to ' + (version || 'the new version') + '. PiRaiders restarts by itself when it is ready.';
  const update = (code, offered) => code === 'UPDATE_INSTALLING' ? updating(offered) : say(UPDATE, code, LATER);
  // One game's state from the loading route, in his words.
  function game(row) {
    if (!row || !own(GAME, row.state)) return { state: 'UNKNOWN', label: 'Not checked yet', detail: 'This PC has not checked this game’s media yet.' };
    const c = row.counts, label = GAME[row.state], answer = detail => ({ state: row.state, label, detail });
    if (row.state === 'READY') return answer(c.waiting ? c.ready + ' of ' + (c.ready + c.waiting) + ' media loaded on this PC. The rest waits for the Scheduler.' : 'All its media is loaded on this PC.');
    if (row.state === 'LOADING') return answer(own(LOADING_WHY, row.code) || 'Loading its media onto this PC.' + (c.ready ? ' ' + c.ready + ' of ' + (c.ready + c.loading) + ' loaded so far.' : ''));
    if (row.state === 'WAITING') return answer(say(WAITING_WHY, row.code, 'Its media waits for the Scheduler.'));
    if (row.state === 'COULD_NOT_LOAD') return answer(say(COULD_NOT_LOAD_WHY, row.reason, COULD_NOT_LOAD_WHY.other));
    return answer('');
  }
  const words = Object.freeze({ COMMAND, COMMAND_SOURCE, WEATHER, WEATHER_GENERAL, COMMAND_RESTART, COMMAND_PATTERN, SOURCE, SOURCE_GENERAL, TRAY, TRAY_HEAD, TRAY_OF, SCHEDULER, GRAPHIC, GRAPHIC_GENERAL, VIDEO, VIDEO_GENERAL, VIDEO_END, GRAPHICS, GRAPHICS_GENERAL, GAME, LOADING_WHY, WAITING_WHY, COULD_NOT_LOAD_WHY, CASPAR, OUTPUT, VIDEO_OFF, NDI, NETWORK, BOARD, own,
    OUTPUT_MODE, REPORT, REPORT_GENERAL, PAIR, UPDATE, AUTOSTART, FIREWALL, LOGOS, SWITCHER, heard, GENERAL, say, update, game });
  if (typeof module === 'object' && module.exports) module.exports = words;
  else root.PiRaidersWords = words;
})(globalThis);
