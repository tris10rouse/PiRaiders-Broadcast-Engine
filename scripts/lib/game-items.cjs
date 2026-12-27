'use strict';
// A game's graphics and videos as one list: neither needs an approval, and each is one place of the lineup. Videos come
// first on an output (VIDEOS_1.md section 4). ADR: docs/adr/videos.md
function createGameItems({ graphics, videos }) {
  // One that can't be read never holds back the other.
  async function load() { const [first] = (await Promise.allSettled([graphics.load(), videos.load()])).filter(value => value.status === 'rejected'); if (first) throw first.reason; }
  const lined = () => [...new Map([...graphics.lined(), ...videos.lined()].map(tuple => [tuple[1], tuple])).values()];
  const items = game => [...videos.gameVideos(game).items, ...graphics.gameGraphics(game).items];
  const parts = game => Object.freeze([...videos.parts(game), ...graphics.parts(game)]);
  function release(playing) { graphics.release(playing); videos.release(playing); }
  return Object.freeze({ load, lined, items, parts, release });
}
module.exports = { createGameItems };
