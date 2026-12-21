// 오프라인 이모지 데이터 + 선택기
import { h, popover, closeMenu } from './util.js';

export const SHORTCODES = {
  smile: '😄', laughing: '😆', joy: '😂', wink: '😉', heart: '❤️', thumbsup: '👍', '+1': '👍', thumbsdown: '👎', '-1': '👎',
  clap: '👏', pray: '🙏', ok_hand: '👌', fire: '🔥', tada: '🎉', eyes: '👀', rocket: '🚀', check: '✅', white_check_mark: '✅',
  x: '❌', warning: '⚠️', question: '❓', exclamation: '❗', 100: '💯', thinking: '🤔', sob: '😭', sweat_smile: '😅',
  coffee: '☕', bulb: '💡', memo: '📝', calendar: '📅', star: '⭐', muscle: '💪', wave: '👋', raised_hands: '🙌',
};

export const CATEGORIES = [
  { name: '자주 사용', icon: '🕘', list: [] },
  { name: '표정', icon: '😀', list: '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😮‍💨 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬'.split(' ') },
  { name: '손짓/사람', icon: '👍', list: '👍 👎 👌 🤌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💪 🦾 👀 🧠 🙇 🙋 🙆 🙅 🤷 🤦 💁 🧑‍💻 👨‍💼 👩‍💼 🧑‍🏫 🏃 🚶 🧘'.split(' ') },
  { name: '하트/기호', icon: '❤️', list: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💯 💢 💥 💫 💦 💨 💬 💭 💤 ✅ ☑️ ✔️ ❌ ❎ ➕ ➖ ❓ ❗ ‼️ ⁉️ ⚠️ 🚫 ⛔ 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ ⭐ 🌟 ✨ ⚡ 🔥 🆗 🆕 🆙 🔝 ▶️ ⏸️ ⏹️ 🔁'.split(' ') },
  { name: '사물/업무', icon: '💼', list: '💼 📁 📂 🗂️ 📅 📆 🗓️ 📇 📈 📉 📊 📋 📌 📍 📎 🖇️ 📏 📐 ✂️ 🗃️ 🗄️ 🗑️ 🔒 🔓 🔑 🔨 🛠️ ⚙️ 🧰 💡 🔦 📝 ✏️ 🖊️ 🖋️ 📒 📕 📗 📘 📙 📚 📖 🔖 💻 🖥️ 🖨️ ⌨️ 🖱️ 💾 💿 📱 ☎️ 📞 📟 📠 📺 📷 🎥 🎧 🎤 📢 📣 🔔 🔕 ⏰ ⏱️ ⌛ ⏳ 💰 💳 🧾 ✉️ 📧 📨 📦 🏷️'.split(' ') },
  { name: '음식/활동', icon: '☕', list: '☕ 🍵 🧋 🍺 🍻 🥂 🍷 🥤 🍞 🥐 🥨 🧀 🍖 🍗 🥩 🍔 🍟 🍕 🌭 🥪 🌮 🍜 🍝 🍣 🍱 🍛 🍚 🍙 🍘 🥟 🍤 🍰 🎂 🧁 🍩 🍪 🍫 🍬 🍎 🍊 🍋 🍌 🍉 🍇 🍓 🍑 🎉 🎊 🎈 🎁 🏆 🥇 🥈 🥉 ⚽ 🏀 ⚾ 🎾 🏐 🏓 ⛳ 🎯 🎮 🎲 🎵 🎶'.split(' ') },
  { name: '자연/여행', icon: '🌴', list: '🌞 🌝 🌛 ⭐ ☁️ ⛅ 🌧️ ⛈️ 🌩️ ❄️ ☃️ 🌈 🌊 🌸 🌷 🌹 🌻 🌼 🌱 🌲 🌳 🌴 🍀 🍁 🍂 🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🦄 🐝 🦋 🐢 🐬 🐳 🚗 🚕 🚌 🚆 🚇 ✈️ 🚀 🚲 🏠 🏢 🏥 🏦 🏫 🗺️ 🏖️ ⛰️'.split(' ') },
];

const RECENT_KEY = 'messenger.recentEmoji';
const DEFAULT_RECENT = ['👍', '❤️', '😂', '🎉', '🙏', '👀', '✅', '🔥', '😮', '😢', '💯', '👏'];

export function recentEmoji() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || DEFAULT_RECENT; } catch { return DEFAULT_RECENT; }
}
export function pushRecent(e) {
  const list = [e, ...recentEmoji().filter((x) => x !== e)].slice(0, 24);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
}

export function emojiPicker(anchor, onPick, opts = {}) {
  CATEGORIES[0].list = recentEmoji();
  const grid = h('div', { class: 'emoji-grid' });
  const tabs = h('div', { class: 'emoji-tabs' });
  const title = h('div', { class: 'emoji-cat-title' });
  const show = (i) => {
    grid.textContent = '';
    title.textContent = CATEGORIES[i].name;
    for (const e of CATEGORIES[i].list) {
      grid.append(h('button', { class: 'emoji-btn', title: e, onclick: () => { pushRecent(e); closeMenu(); onPick(e); } }, e));
    }
    [...tabs.children].forEach((t, j) => t.classList.toggle('active', j === i));
  };
  CATEGORIES.forEach((c, i) => tabs.append(h('button', { class: 'emoji-tab', title: c.name, onclick: () => show(i) }, c.icon)));
  const el = popover(anchor, h('div', { class: 'emoji-picker' }, tabs, title, grid), { className: 'emoji-pop', ...opts });
  show(0);
  return el;
}
