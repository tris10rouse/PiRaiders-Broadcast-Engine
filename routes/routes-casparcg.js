
// -------------------------------------------------------
// Handle Express server routes for the CasparCG commands.
// -------------------------------------------------------
var express = require("express");
const router = express.Router();
const path = require('path');

const logger = require('../utils/logger');
logger.debug('Caspar-route loading...');
const spx = require('../utils/spx_server_functions.js');

const { ownAddress } = require('../utils/own_address.js');
const ipad = ownAddress(); // my ip address
const port = config.general.port || 5656;

const PlayoutCCG = require('../utils/playout_casparCG.js');
const spxAuth = require('../utils/spx_auth.js');
const { inTurn } = require('../utils/save_queue.js');
const { openFolder } = require('../utils/spx_safe.js');


// ROUTES CCG -----------------------------------------------------------------------------------
router.get('/', function (req, res) {
  res.send('Nothing here. Go away!');
});

router.get('/system', function (req, res) {
  res.send('Nothing here. Get lost.');
});

router.get('/requestInfo', spxAuth.SignedIn, async (req, res) => {
  var SERVER  = req.query.server;   // ?server=OVERLAY
  var COMMAND = req.query.command;  // &command=INFO
  // console.log('requestInfo from ' + SERVER + ', cmd: ' + COMMAND);
  const target = global.CCGSockets[PlayoutCCG.getSockIndex(String(SERVER || ''))];
  if (!target || !COMMAND) { return res.status(404).send('Unknown server, or no command.'); }
  const CasparRequest = new net.Socket();
  const answer = (status, data) => {
    CasparRequest.destroy();
    if (!res.headersSent) { res.set('Content-Type', 'text/plain'); res.status(status).send(data); }
  };
  CasparRequest.setTimeout(5000, () => answer(504, 'CasparCG did not answer.'));
  CasparRequest.once('data', data => answer(200, data));
  CasparRequest.on('error', error => answer(502, 'No connection to CasparCG: ' + error.code));
  CasparRequest.connect(target.spxport, target.spxhost, () => CasparRequest.write(COMMAND + '\r\n'));
});

router.get('/system/:data', spxAuth.SignedIn, (req, res) => {
  // same principle as with /control/:data
  // do OpSys level stuff, open folders etc..
  //
  // NOTE: This endpoint is in the WRONG PLACE
  //       it should be moved to a more generic place
  //
  // console.log('System utilities / ' + req.params.data);
  let data;
  try { data = JSON.parse(req.params.data); } catch (error) { return res.sendStatus(400); }
  let directoryPath = "";
  logger.verbose('System utilities / ' + JSON.stringify(data));
  res.sendStatus(200);
  switch (data.command) {

    case 'DATAFOLDER':
      directoryPath = path.normalize(config.general.dataroot);
      openFolder(directoryPath);
      break;

    case 'TEMPLATEFOLDER':
      // directoryPath = path.normalize(config.general.templatefolder);
      directoryPath = path.join(spx.getStartUpFolder(), 'ASSETS', 'templates');
      openFolder(directoryPath);
      break;

    case 'CHECKCONNECTIONS':
      // console.log('CCG: Checking server connections...');
      spx.checkServerConnections();
      break;

    case 'RESTARTSERVER':
      // 
      logger.error('RESTART SERVER REQUEST RECEIVED. Will try to kill and restart using process manager.');
      process.exit(2);
      break;

  }
});

router.post('/disable', spxAuth.SignedIn, inTurn(() => global.configfileref, async (req, res) => {
  // Added in 1.1.0. Set "disabled" state of the given CasparCG server
  // This only affects playback commands. Initialization works normally.
  logger.verbose('CasparCG server ' + req.body.server + ' disabled to ' + req.body.disabled);
  try {
    var ConfigFile = global.configfileref;
    var ConfigData = spx.GetJsonData(ConfigFile);
    if (ConfigData.casparcg.servers) {
      ConfigData.casparcg.servers.forEach((serverItem,index) => {
        if (serverItem.name == req.body.server) {
          serverItem.disabled = req.body.disabled
        }
      });
    }
    await spx.saveConfig(ConfigData); // in memory also
    let response = ['Config changed']
    res.status(200).send(response); // ok 200 AJAX RESPONSE
  } catch (error) {
      console.error('ERROR', error);
      let errmsg = 'Server error in CCG disable [' + error + ']';
      logger.error(errmsg);
      res.status(500).send(errmsg)  // error 500 AJAX RESPONSE
  };
}));


// Create all required Socket Connections for CasparCG servers specified in config.json
const net = require('net')
let ServerDataForLogger = [];

if (config.casparcg) {
  config.casparcg.servers.forEach((element,index) => {
    const CurName = element.name;
    const CurHost = element.host;
    const CurPort = element.port;

    ServerDataForLogger.push({ name: CurName, host: CurHost, port: CurPort });

    // next two lines creates a dynamic variable for this loop iteration
    // Changed in 1.3.0, from:
    // var CurCCG = CurName + "= undefined";
    // eval(CurCCG);

    // ..to:
    var CurCCG = new net.Socket();
    // end of change

    global.CCGSockets.push(CurCCG); // --> PUSH Socket object to a global array for later use
    CurCCG.spxname = CurName; // save each entry a name for later searching!
    CurCCG.spxhost = CurHost; // save each entry a host for later searching! (v.1.0.14)
    CurCCG.spxport = CurPort; // save each entry a port for later searching! (v.1.0.14)

    CurCCG.connect(CurPort, CurHost, function () {
      ServerDataForLogger.push({ name: CurName, host: CurHost, port: CurPort });
      data = { spxcmd: 'updateServerIndicator', indicator: 'indicator' + index, color: '#00CC00' };
      io.emit('SPXMessage2Client', data);
      data = { spxcmd: 'updateStatusText', status: 'Communication established with ' + CurName + '.' };
      io.emit('SPXMessage2Client', data);
      logger.verbose('SPX connected to CasparCG as \'' + CurName + '\' at ' + CurHost + ":" + CurPort + '.');
    });

    CurCCG.on('data', function (data) {
      logger.verbose('SPX received data from CasparCG ' + CurName + ': ' + data);

      // we must parse the data so we can evaluate it...
      let CCG_RETURN_TEXT = String(data).replace('\r','').replace('\n',''); // convert return object to string, strip \r\n
      let CCG_RETURN_CODE = CCG_RETURN_TEXT.substring(0, 2); // first two chars
      switch (CCG_RETURN_CODE) {
        case "20":
          logger.verbose('Comms good with ' + CurName + ": " + CCG_RETURN_TEXT);
          break;

        case "40":
          logger.error(CurName + ' CasparCG response: ' + CCG_RETURN_TEXT );
          logger.debug('Verify CasparCG\'s (' + CurName + ') access to templates on SPX server at ' + spx.getTemplateSourcePath());
          data = { spxcmd: 'updateStatusText', status: 'Error in comms with ' + CurName + '.' };
          io.emit('SPXMessage2Client', data);
          break;

        case "50":
          logger.error('Failed ' + CurName + ": " + CCG_RETURN_TEXT);
          data = { spxcmd: 'updateStatusText', status: CurName + ' failed.' };
          io.emit('SPXMessage2Client', data);
          break;

        default:
          logger.error('Unknown status value ' + CurName + ' - ' + CCG_RETURN_CODE + ' - ' + CCG_RETURN_TEXT);
          break;
      }


      // SocketIO call to client
      data = { spxcmd: 'updateServerIndicator', indicator: 'indicator' + index, color: '#00CC00' };
      io.emit('SPXMessage2Client', data);
      if (data.toString().endsWith('exit')) {
        CCGclient.destroy();
      }
    });

    CurCCG.on('close', function () {
      // SocketIO call to client
      data = { spxcmd: 'updateServerIndicator', indicator: 'indicator' + index, color: '#CC0000' };
      io.emit('SPXMessage2Client', data);
      data = { spxcmd: 'updateStatusText', status: 'Connection to ' + CurName + ' was closed.' };
      io.emit('SPXMessage2Client', data);
      logger.verbose('SPX connection to CasparCG "' + CurName + '" closed (' + CurHost + ':' + CurPort + ').');
    });

    CurCCG.on('error', function (err) {
      // console.log('Still 4?', CurCCG.connecting)
      data = { spxcmd: 'updateServerIndicator', indicator: 'indicator' + index, color: '#CC0000' };
      io.emit('SPXMessage2Client', data);

      data = { spxcmd: 'updateStatusText', status: 'Communication error with ' + CurName + '.' };
      io.emit('SPXMessage2Client', data);

      logger.warn('Unable to connect CasparCG "' + CurName + '" (' + CurCCG.spxhost + ':'  + CurCCG.spxport + '). Is it running?');
      // console.log('Sockets: ', global.CCGSockets);
    });

    // console.log('Still 3?', CurCCG.connecting)
  });
}; // end if 

logger.debug('ServerDataForLogger during init: ' + JSON.stringify(ServerDataForLogger));
module.exports = router;