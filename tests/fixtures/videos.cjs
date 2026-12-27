'use strict';
// Made-up videos and the Scheduler's list of them (VIDEOS_1.md), as the exchange folder would hold them.
const crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
const FOLDER = path.join(__dirname, 'videos');
const clip = name => fs.readFileSync(path.join(FOLDER, name));
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const example = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'videos-1', name + '.json'), 'utf8'));
const videoId = name => 'vid_' + sha(Buffer.from(name)).slice(0, 32);
// games: { eventKey: [{ name, bytes or problem, type, output, atEnd, sound, systemKey }] }
function listOf(games, { sequence = 1, systems = example('valid').systems, ...root } = {}) {
  const doc = { ...example('valid'), systems, ...root, videosSequence: sequence, files: [] }, [sample] = doc.events, keys = new Map();
  doc.events = Object.entries(games).map(([eventKey, videos]) => ({ ...sample, eventKey, videos: videos.map((video, index) => {
    const { name, bytes, type = 'mp4', output = 1, atEnd = 'black', sound = true, systemKey = systems[0].systemKey, problem = null } = video;
    let fileKey = null;
    if (bytes) {
      const digest = sha(bytes); fileKey = keys.get(digest);
      if (!fileKey) { fileKey = 'f' + (keys.size + 1); keys.set(digest, fileKey); doc.files.push({ fileKey, type, byteLength: bytes.length, sha256: digest, deliveryPath: 'videos/files/' + digest + '.' + type }); }
    }
    return { position: index + 1, videoId: videoId(eventKey + name), systemKey, displayLabel: name, output, atEnd, sound, fileKey, problem };
  }) }));
  return doc;
}
function publish(root, doc, files = []) {
  fs.mkdirSync(path.join(root, 'videos', 'files'), { recursive: true });
  for (const { bytes, type = 'mp4' } of files) fs.writeFileSync(path.join(root, 'videos', 'files', sha(bytes) + '.' + type), bytes);
  fs.writeFileSync(path.join(root, 'videos', 'catalog.json'), JSON.stringify(doc));
}
module.exports = { FOLDER, clip, sha, example, videoId, listOf, publish };
