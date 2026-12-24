// Three phones on one page. The first starts a game and the others join it.

const NAMES = ['Sam', 'Ana', 'Ben', 'Cal', 'Dee', 'Eli', 'Fay', 'Gus'];
const phones = document.getElementById('phones');
let code = null;

function add() {
  const seat = phones.children.length + 1;
  if (seat > NAMES.length) return;
  const name = NAMES[seat - 1];
  const frame = Object.assign(document.createElement('iframe'), { title: `${name}’s phone`, allow: 'microphone' });
  phones.append(frame);
  frame.src = seat === 1 ? `/?seat=${seat}&as=${name}` : `/${code}?seat=${seat}&as=${name}`;
}

addEventListener('message', ({ origin, data }) => {
  if (origin !== location.origin || !data?.contact || code) return;
  code = data.contact;
  add();
  add();
});

document.getElementById('more').onclick = () => code && add();
document.getElementById('fresh').onclick = () => {
  for (const key of Object.keys(sessionStorage)) if (key.startsWith('contact:seat')) sessionStorage.removeItem(key);
  location.reload();
};

add();
