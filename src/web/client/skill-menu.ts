import {
  extractSkillQuery,
  rankSkillCompletions,
  skillTokenStripEnd,
  type SkillCompletion,
} from "@core/composer";
import { escapeHtml } from "@core/html";
import { replaceRange } from "./editor.ts";
import { createMenu, handleMenuKey } from "./menu.ts";
import type { SkillDrafts } from "./skills.ts";

function row(skill: SkillCompletion, index: number, selected: boolean): string {
  const name = escapeHtml(skill.name);
  const manual = skill.manual
    ? '<span class="composer-command-manual">Manual</span>'
    : "";
  const description = skill.description
    ? `<span class="composer-command-description">${escapeHtml(skill.description)}</span>`
    : "";
  const check = selected
    ? '<span class="composer-skill-check" aria-hidden="true">✓</span><span class="sr-only">, added</span>'
    : "";
  return `<button type="button" class="menu-item composer-command composer-skill-completion${selected ? " is-selected" : ""}" data-index="${String(index)}" data-skill-id="${escapeHtml(skill.id)}" data-skill-name="${name}"><span class="composer-command-name">$${name}${manual}</span>${description}${check}</button>`;
}

export function setUpSkillMenu(
  form: HTMLElement,
  skills: SkillDrafts,
  signal: AbortSignal,
) {
  const textarea = () =>
    form.querySelector<HTMLTextAreaElement>("#composer-text");
  const tokenAtCaret = () => {
    const area = textarea();
    return area && extractSkillQuery(area.value, area.selectionStart);
  };
  let generation = 0;
  let currentQuery = "";
  let navigated = false;
  let renderedBody = "";
  const menu = createMenu(
    "skill-menu",
    (item) => {
      const area = textarea();
      const token = area && extractSkillQuery(area.value, area.selectionStart);
      const { skillId: id, skillName: name } = item.dataset;
      if (area && token && token.query === currentQuery && id && name) {
        replaceRange(
          area,
          token.start,
          skillTokenStripEnd(area.value, token.end),
          "",
          0,
        );
        skills.add({ id, name });
      }
      close();
    },
    form,
    signal,
  );

  function close(): void {
    generation++;
    navigated = false;
    menu.close();
  }

  function render(
    query: string,
    catalog: readonly SkillCompletion[],
    background = false,
  ): void {
    const preserve = background && menu.isOpen() && query === currentQuery;
    currentQuery = query;
    const selected = skills.selectedIds();
    const matches = rankSkillCompletions(catalog, currentQuery, selected);
    const count = matches.length;
    if (!count && currentQuery) {
      menu.close();
      return;
    }
    const noun = currentQuery
      ? count === 1
        ? "match"
        : "matches"
      : count === 1
        ? "skill"
        : "skills";
    const body = count
      ? matches
          .map((skill, i) => row(skill, i, selected.has(skill.id)))
          .join("")
      : '<div class="composer-command-empty">No skills found</div>';
    if (preserve && body === renderedBody) return;
    renderedBody = body;
    const activeId = preserve
      ? menu.element.querySelector<HTMLElement>('[data-active="true"]')
          ?.dataset["skillId"]
      : undefined;
    const activeIndex = activeId
      ? matches.findIndex((skill) => skill.id === activeId)
      : -1;
    if (activeIndex < 0) navigated = false;
    const hint = count
      ? `<span class="composer-menu-hint">${currentQuery || navigated ? "Tab / Enter" : "Tab"}</span>`
      : "";
    menu.render(
      `<div class="composer-menu-header"><span>Skills · ${String(count)} ${noun}</span>${hint}</div><div class="composer-command-list">${body}</div>`,
      Math.max(0, activeIndex),
    );
  }
  form.addEventListener(
    "focusout",
    (event) => {
      if (event.target === textarea()) close();
    },
    { signal },
  );
  return {
    refresh() {
      const token = tokenAtCaret();
      if (!token) {
        close();
        return;
      }
      const request = ++generation;
      const cached = skills.catalog;
      if (cached) render(token.query, cached);
      void skills.load()?.then(() => {
        if (
          request !== generation ||
          signal.aborted ||
          !form.isConnected ||
          skills.catalog === cached
        )
          return;
        const current = tokenAtCaret();
        if (current && skills.catalog)
          render(current.query, skills.catalog, true);
        else close();
      });
    },
    close,
    handleKey(event: KeyboardEvent, sendNow: boolean) {
      if (!menu.isOpen()) return false;
      if (tokenAtCaret()?.query !== currentQuery) {
        close();
        return false;
      }
      const activeBeforeMove =
        !currentQuery &&
        !navigated &&
        (event.key === "ArrowUp" || event.key === "ArrowDown")
          ? menu.element.querySelector('[data-active="true"]')
          : null;
      const handled = handleMenuKey(
        menu,
        event,
        sendNow && (currentQuery !== "" || navigated),
        close,
      );
      if (activeBeforeMove && !activeBeforeMove.hasAttribute("data-active")) {
        navigated = true;
        const hint = menu.element.querySelector(".composer-menu-hint");
        if (hint) hint.textContent = "Tab / Enter";
      }
      return handled;
    },
  };
}
