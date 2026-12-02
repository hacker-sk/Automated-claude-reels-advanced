// Pool for the browsing-history warm-up (human.js). Each run opens 2 to 4 DIFFERENT sites picked at random from this list,
// all of them about images, art, design and video, so the history looks like someone looking for visual ideas.
// Add or remove sites freely; only plain public pages that need no login and open without a cookie wall work well.
const SITES = [
  "https://unsplash.com/",
  "https://www.pexels.com/",
  "https://pixabay.com/",
  "https://www.behance.net/",
  "https://dribbble.com/",
  "https://www.artstation.com/",
  "https://www.pinterest.com/",
  "https://www.deviantart.com/",
  "https://www.canva.com/",
  "https://www.freepik.com/",
  "https://www.youtube.com/",
  "https://www.reddit.com/r/Art/",
  "https://en.wikipedia.org/wiki/Special:Random",
  "https://en.wikipedia.org/wiki/Main_Page",
  "https://www.google.com/"
];

function shuffle(a) {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = b[i]; b[i] = b[j]; b[j] = t; }
  return b;
}

// 2, 3 or 4 different sites, in random order.
function pickSites() {
  const n = 2 + Math.floor(Math.random() * 3);
  return shuffle(SITES).slice(0, n);
}

module.exports = { SITES, pickSites };
