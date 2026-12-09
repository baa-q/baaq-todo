let activeMenu;

export function closeContextMenu(restoreFocus = false) {
  if (!activeMenu) return;
  const { menu, anchor } = activeMenu;
  menu.remove();
  activeMenu = null;
  if (restoreFocus && anchor?.isConnected) anchor.focus({ preventScroll: true });
}

export function openContextMenu(event, items, anchor) {
  event.preventDefault();
  closeContextMenu();
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', '업무 메뉴');
  for (const item of items) {
    if (item.separator) {
      const line = document.createElement('hr');
      line.setAttribute('role', 'separator');
      menu.append(line);
      continue;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.textContent = item.label;
    button.disabled = Boolean(item.disabled);
    if (item.danger) button.className = 'danger';
    button.onclick = () => { closeContextMenu(); item.action(); };
    menu.append(button);
  }
  document.body.append(menu);
  activeMenu = { menu, anchor };
  const bounds = anchor.getBoundingClientRect();
  const keyboard = event.type === 'keydown' || (event.clientX === 0 && event.clientY === 0);
  const x = keyboard ? bounds.left + 12 : event.clientX;
  const y = keyboard ? bounds.top + 12 : event.clientY;
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
  const buttons = [...menu.querySelectorAll('button:not(:disabled)')];
  buttons[0]?.focus({ preventScroll: true });
  menu.onkeydown = e => {
    const index = buttons.indexOf(document.activeElement);
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeContextMenu(true); }
    else if (['ArrowDown','ArrowUp','Home','End'].includes(e.key)) {
      e.preventDefault();
      const target = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[target]?.focus();
    }
  };
}

document.addEventListener('pointerdown', e => { if (activeMenu && !activeMenu.menu.contains(e.target)) closeContextMenu(); }, true);
// A right-click may first scroll the task into view. Its delayed scroll event
// must not immediately dismiss the newly opened menu.
document.addEventListener('wheel', e => { if (activeMenu && !activeMenu.menu.contains(e.target)) closeContextMenu(); }, {capture:true,passive:true});
document.addEventListener('touchmove', e => { if (activeMenu && !activeMenu.menu.contains(e.target)) closeContextMenu(); }, {capture:true,passive:true});
window.addEventListener('blur', () => closeContextMenu());
window.addEventListener('resize', () => closeContextMenu());
