// Saves that failed after their map left the screen. Kept outside any page, because the viewer that
// started the save may be gone by the time it fails. In memory only. Each failure is its own notice: two
// maps can share a title, and a map that was reopened can lose a change its newer copy never had.
let notices = [];
let nextId = 1;
const listeners = new Set();
const publish = next => { notices = next; listeners.forEach(listener => listener()); };

export const subscribeLostSaves = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export const lostSaves = () => notices;
export const dismissLostSaves = () => publish([]);
export const reportLostSave = title => { publish([...notices, { id: nextId, title }]); nextId += 1; };
