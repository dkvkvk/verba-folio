// Universal custom rounded dropdown popover for all <select> controls.
// Intercepts native OS select popups across every browser while keeping the real
// <select> DOM element focused, accessible, and 100% compatible with native events.
(function (root) {
  "use strict";

  let activeSelect = null;
  let menuEl = null;
  let optionEls = [];
  let activeIndex = -1;

  function isEnhanceable(el) {
    if (!el || el.tagName !== "SELECT") return false;
    if (el.disabled || el.multiple) return false;
    if (Number(el.getAttribute("size") || 0) > 1) return false;
    return true;
  }

  function closeMenu(restoreFocus = false) {
    const prev = activeSelect;
    if (activeSelect) {
      activeSelect.removeAttribute("data-select-open");
      activeSelect.removeAttribute("aria-expanded");
      activeSelect = null;
    }
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
    }
    optionEls = [];
    activeIndex = -1;
    if (restoreFocus && prev && prev.isConnected) {
      prev.focus({ preventScroll: true });
    }
  }

  function highlight(index) {
    if (!optionEls.length) return;
    let next = index;
    const total = optionEls.length;
    for (let step = 0; step < total; step++) {
      const idx = ((next % total) + total) % total;
      if (optionEls[idx].getAttribute("aria-disabled") !== "true") {
        activeIndex = idx;
        break;
      }
      next += index >= activeIndex ? 1 : -1;
    }
    optionEls.forEach((btn, i) => {
      btn.classList.toggle("is-active", i === activeIndex);
    });
    const current = optionEls[activeIndex];
    if (current) current.scrollIntoView({ block: "nearest" });
  }

  function commitOption(optEl) {
    if (!activeSelect || !optEl || optEl.getAttribute("aria-disabled") === "true") return;
    const select = activeSelect;
    const idx = Number(optEl.dataset.optionIndex);
    const changed = select.selectedIndex !== idx;
    closeMenu(true);
    if (Number.isInteger(idx) && idx >= 0 && idx < select.options.length) {
      select.selectedIndex = idx;
      if (changed) {
        select.dispatchEvent(new Event("input", { bubbles: true }));
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
  }

  function positionMenu(select, menu) {
    const rect = select.getBoundingClientRect();
    const margin = 8;
    const gap = 5;
    const maxWidth = Math.max(200, window.innerWidth - margin * 2);
    menu.style.minWidth = `${Math.min(Math.round(rect.width), maxWidth)}px`;
    menu.style.maxWidth = `${maxWidth}px`;

    // Measure after mounting invisibly to decide upward vs downward placement
    const menuRect = menu.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;
    const openUp = spaceBelow < Math.min(menuRect.height, 220) && spaceAbove > spaceBelow;
    const availHeight = Math.max(120, Math.min(320, openUp ? spaceAbove : spaceBelow));
    menu.style.maxHeight = `${Math.floor(availHeight)}px`;

    const finalHeight = Math.min(menu.scrollHeight + 12, availHeight);
    const top = openUp
      ? Math.max(margin, rect.top - finalHeight - gap)
      : Math.min(window.innerHeight - finalHeight - margin, rect.bottom + gap);

    const width = Math.min(Math.max(rect.width, menuRect.width), maxWidth);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));

    menu.style.top = `${Math.round(top)}px`;
    menu.style.left = `${Math.round(left)}px`;
    menu.dataset.placement = openUp ? "top" : "bottom";
  }

  function openMenu(select) {
    if (!isEnhanceable(select)) return;
    if (activeSelect === select) {
      closeMenu(true);
      return;
    }
    closeMenu(false);

    activeSelect = select;
    select.setAttribute("data-select-open", "true");
    select.setAttribute("aria-expanded", "true");
    select.focus({ preventScroll: true });

    const menu = document.createElement("div");
    menu.className = "vf-select-menu";
    menu.setAttribute("role", "listbox");
    const label = select.getAttribute("aria-label") || select.labels?.[0]?.textContent?.trim();
    if (label) menu.setAttribute("aria-label", label);

    optionEls = [];
    let flatIndex = 0;

    function appendOption(opt) {
      const idx = flatIndex++;
      if (opt.hidden) return;
      const item = document.createElement("button");
      item.type = "button";
      item.className = "vf-select-option";
      item.setAttribute("role", "option");
      item.dataset.optionIndex = String(idx);
      const selected = idx === select.selectedIndex;
      item.setAttribute("aria-selected", String(selected));
      if (selected) item.classList.add("is-selected");
      if (opt.disabled) {
        item.disabled = true;
        item.setAttribute("aria-disabled", "true");
      }

      const textSpan = document.createElement("span");
      textSpan.className = "vf-select-option-label";
      textSpan.textContent = opt.textContent || "";
      item.appendChild(textSpan);

      if (selected) {
        const check = document.createElement("span");
        check.className = "vf-select-option-check";
        check.setAttribute("aria-hidden", "true");
        check.textContent = "✓";
        item.appendChild(check);
      }

      item.addEventListener("pointerenter", () => {
        const pos = optionEls.indexOf(item);
        if (pos >= 0) highlight(pos);
      });
      item.addEventListener("mousedown", (e) => {
        e.preventDefault(); // Keep focus lifecycle deterministic
      });
      item.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        commitOption(item);
      });

      optionEls.push(item);
      menu.appendChild(item);
    }

    for (const child of Array.from(select.children)) {
      if (child.tagName === "OPTGROUP") {
        if (child.hidden) {
          flatIndex += child.children.length;
          continue;
        }
        const header = document.createElement("div");
        header.className = "vf-select-group";
        header.textContent = child.label || "";
        menu.appendChild(header);
        for (const opt of Array.from(child.children)) {
          if (opt.tagName === "OPTION") appendOption(opt);
        }
      } else if (child.tagName === "OPTION") {
        appendOption(child);
      }
    }

    const host = select.closest("dialog[open]") || document.body;
    menu.style.visibility = "hidden";
    host.appendChild(menu);
    menuEl = menu;

    positionMenu(select, menu);
    menu.style.visibility = "";

    const selPos = optionEls.findIndex((el) => el.classList.contains("is-selected"));
    highlight(selPos >= 0 ? selPos : 0);
  }

  function bindGlobalSelectEnhancer() {
    if (typeof document === "undefined" || document._vfSelectBound) return;
    document._vfSelectBound = true;

    // Intercept mouse press on <select> to suppress OS native popup
    document.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return;
      const select = event.target instanceof Element ? event.target.closest("select") : null;
      if (select && isEnhanceable(select)) {
        event.preventDefault();
        openMenu(select);
        return;
      }
      if (activeSelect && menuEl && !menuEl.contains(event.target)) {
        closeMenu(false);
      }
    }, true);

    // Keyboard open & navigation
    document.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (activeSelect && menuEl) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeMenu(true);
        } else if (event.key === "Tab") {
          closeMenu(false);
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          highlight(activeIndex + 1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          highlight(activeIndex - 1);
        } else if (event.key === "Home") {
          event.preventDefault();
          highlight(0);
        } else if (event.key === "End") {
          event.preventDefault();
          highlight(optionEls.length - 1);
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (optionEls[activeIndex]) commitOption(optionEls[activeIndex]);
        }
        return;
      }

      const target = event.target;
      if (target instanceof Element && isEnhanceable(target)) {
        if (event.key === " " || event.key === "Enter" || (event.altKey && event.key === "ArrowDown")) {
          event.preventDefault();
          openMenu(target);
        }
      }
    }, true);

    // Close on scroll outside menu or window resize
    window.addEventListener("scroll", (event) => {
      if (!activeSelect || !menuEl) return;
      if (event.target === menuEl || (event.target instanceof Node && menuEl.contains(event.target))) return;
      closeMenu(false);
    }, true);

    window.addEventListener("resize", () => {
      if (activeSelect && menuEl) positionMenu(activeSelect, menuEl);
    });

    window.addEventListener("blur", () => closeMenu(false));
  }

  bindGlobalSelectEnhancer();
  root.VerbaSelect = { openMenu, closeMenu };
})(typeof window !== "undefined" ? window : globalThis);
