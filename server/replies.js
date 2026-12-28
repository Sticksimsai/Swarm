// What the swarm says back on X. Each reply is put together from what was asked, but only out of our
// own words: a person's text is never repeated, so nobody can make the account say something.
const THEMES = [
  [/\b(better|new|nicer|cleaner|modern|improve\w*|redesign\w*|fix)\b.*\b(ui|ux|design|look|interface|layout|styling|frontend)\b|\b(ui|ux|redesign|prettier)\b/i, 'a better UI'],
  [/\bdark\s?(mode|theme)\b/i, 'dark mode'],
  [/\blight\s?(mode|theme)\b/i, 'a light mode'],
  [/\bleader\s?boards?\b|\brankings?\b/i, 'a leaderboard'],
  [/\b(mobile|phones?|responsive)\b/i, 'a proper phone version'],
  [/\b(multiplayer|co-?op)\b/i, 'multiplayer'],
  [/\b(into|it|like) an? (\w+ )?game\b|\bgamif\w+/i, 'a game twist'],
  [/\b(animations?|animated|motion)\b/i, 'animation'],
  [/\b(charts?|graphs?)\b/i, 'charts'],
  [/\bdashboards?\b/i, 'a dashboard'],
  [/\b(search|filters?)\b/i, 'search'],
  [/\b(notifications?|alerts?)\b/i, 'alerts'],
  [/\b(sounds?|music|audio)\b/i, 'sound'],
  [/\b(3d|three\s?js)\b/i, 'some 3D'],
  [/\b(faster|speed|performance)\b/i, 'more speed'],
  [/\b(simpler|simple|easier|minimal)\b/i, 'a simpler feel'],
  [/\bchat\b/i, 'chat'],
];
export function themes(wish) {
  // "no dark mode" is the opposite of asking for it, so do not guess
  if (!wish || /\b(no|not|non|without|never|remove|drop|less|don'?t|dont|stop|instead of)\b/i.test(wish)) return [];
  return THEMES.filter(([re]) => re.test(wish)).map(([, name]) => name).slice(0, 3);
}
const join = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
export const wantsFork = (note) => /\b(fork|clone)\b/i.test(note || '') && !/\b(don'?t|dont|do not|no|not|never)\s+(fork|clone)/i.test(note);

// The same tag always gets the same words, while two tags in a row rarely do.
const pick = (seed, list) => list[Number(BigInt(String(seed).replace(/\D/g, '') || 0) % 9973n) % list.length];

// repo: what GitHub said about a repository linked in the post, or null when none was found yet
export function opening({ seed, v, link, ahead = 0, note = '', wish = '', repo = null, canFork = false, own = false }) {
  const name = `Swarm v${v}`, wants = themes(wish);
  // a dotted name such as next.js would turn into a web link on X
  const called = repo && /^[A-Za-z0-9_-]{2,24}$/.test(repo.full_name.split('/')[1]) ? repo.full_name.split('/')[1] : 'this repo';
  const extra = !wish || (own && !wants.length) ? '' : wants.length ? ` On the list: ${join(wants)}.` : ' Your request is on the list.';
  const fork = canFork && wantsFork(note);
  let what;
  if (own) what = ahead ? `${name} will research this and build it.` : pick(seed, [`On it. ${name} is researching this now, then building it.`, `The bees are out. ${name} is on the research, then the build.`, `Say less. ${name} is digging in and building this.`]);
  else if (fork && repo && repo.open) what = ahead ? `${name} will fork ${called}.` : pick(seed, [`Forking ${called} now. ${name} is on it.`, `${name} is in. Forking ${called} right now.`, `Say less. ${name} is forking ${called}.`, `The bees are out. ${name} is forking ${called}.`]);
  else if (fork && repo) what = `No open licence on ${called}, so it can't be forked. ${name} ${ahead ? 'will build' : 'is building'} its own version instead.`;
  else if (fork) what = ahead ? `${name} will track down the code and fork it if the licence allows.` : pick(seed, [`On it. ${name} is tracking down the code to fork.`, `The bees are out. ${name} is hunting for the repo to fork.`, `${name} is in, looking for the code to fork.`]);
  else what = ahead ? `${name} will take this apart and build its own version.` : pick(seed, [`The bees are out. ${name} is taking this apart to build its own version.`, `On it. ${name} is digging in, then building its own version.`, `${name} just landed on this. Research first, then its own version.`, `Swarming. ${name} is pulling this apart and building its own.`]);
  const end = ahead
    ? ` It's ${ahead === 1 ? 'next' : `number ${ahead + 1}`} in line and goes live here:`
    : ` ${pick(String(seed) + '7', ['Watch it live:', 'Watch the bees work:', 'Live view:', 'Come watch:'])}`;
  const whole = `${what}${extra}${end}\n${link}`;
  return whole.length <= 270 ? whole : `${what}${end}\n${link}`;
}
export const already = ({ v, link, done, fork }) => (done
  ? `The bees got here first. Swarm v${v} already took this one apart${fork ? ', forked it' : ''} and built its own version. Have a look:\n${link}\n\nWant it done differently? Tag again and say what to change.`
  : `Swarm v${v} is already on this one. Jump in and watch:\n${link}`);
export const spent = () => "That's all your swarms for today. The bees are yours again tomorrow.";
export const full = () => 'The hive is full for today. Tag again tomorrow and a swarm will take it.';
