import type { SkillCompletion } from "@core/composer";
import { ATTACHMENT_REMOVE_ICON, SKILL_WARNING_ICON } from "@web/views/icons";
import type { SkillSelection } from "@core/ports";
import { skillSelections, uniqueSkills } from "@core/skill-prompt";
import {
  draftChanged,
  draftKey,
  onDraftChange,
  openDraft,
  saveDraft,
  saveDraftLater,
} from "./drafts.ts";

function parse(value: string | undefined): SkillSelection[] {
  return skillSelections(value ?? "[]") ?? [];
}

function chip(skill: SkillSelection, unavailable: boolean): HTMLElement {
  const item = document.createElement("span");
  item.className = "composer-skill-chip";
  item.title = skill.name;
  if (unavailable) {
    item.classList.add("is-unavailable");
    const icon = document.createElement("span");
    icon.className = "composer-skill-chip-icon";
    icon.innerHTML = SKILL_WARNING_ICON;
    item.append(icon);
  }
  const name = document.createElement("span");
  name.className = "composer-skill-chip-name";
  name.textContent = skill.name;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "composer-skill-chip-remove";
  remove.dataset["removeSkillId"] = skill.id;
  remove.setAttribute(
    "aria-label",
    `Remove ${unavailable ? "unavailable " : ""}skill ${skill.name}`,
  );
  remove.innerHTML = ATTACHMENT_REMOVE_ICON;
  item.append(name, remove);
  return item;
}

export type SkillDrafts = {
  readonly catalog: readonly SkillCompletion[] | undefined;
  load(): Promise<void> | undefined;
  selectedIds(): Set<string>;
  add(skill: SkillSelection): void;
  count(): number;
  restore(skills: SkillSelection[]): void;
};

/** Owns the form controls for the draft’s selected skills. */
export function setUpSkills(
  form: HTMLElement,
  changed: () => void,
  signal: AbortSignal,
): SkillDrafts {
  const chips = form.querySelector<HTMLElement>("#skill-chips");
  const field = form.querySelector<HTMLInputElement>("#composer-skills");
  const label = form.querySelector<HTMLElement>("#skills-label");
  const menu = form.querySelector<HTMLElement>("#skills-menu");
  const filter = form.querySelector<HTMLInputElement>("#skills-filter");
  const results = form.querySelector<HTMLElement>("#skills-results");
  const trigger = form.querySelector<HTMLElement>("#skills-trigger");
  const selector = form.querySelector<HTMLElement>("#skills-selector");
  const draft = openDraft(
    draftKey(form.dataset["sessionId"] ?? null, form.dataset["cwd"] ?? null),
  );
  const restored =
    form.querySelector<HTMLTextAreaElement>("#composer-text")?.dataset[
      "restoredSkills"
    ];
  if (restored !== undefined) {
    draft.skills = parse(restored);
    draft.revision += 1;
    saveDraft(draft);
  }

  let catalog: SkillCompletion[] | undefined;
  let known = new Set<string>();
  // Popover, restored chips and inline completion share this form-scoped request.
  let loadedAt = 0;
  let pending: Promise<void> | undefined;

  function rows(): HTMLElement[] {
    return [
      ...(results?.querySelectorAll<HTMLElement>("[data-skill-id]") ?? []),
    ];
  }
  function syncChipOverflow(): void {
    if (!chips) return;
    chips.classList.toggle(
      "has-overflow-right",
      chips.scrollWidth - chips.clientWidth - chips.scrollLeft > 1,
    );
    chips.classList.toggle("has-overflow-left", chips.scrollLeft > 1);
  }
  if (chips) {
    chips.addEventListener("scroll", syncChipOverflow, {
      passive: true,
      signal,
    });
    window.addEventListener("resize", syncChipOverflow, { signal });
    const resize = new ResizeObserver(syncChipOverflow);
    resize.observe(chips);
    signal.addEventListener(
      "abort",
      () => {
        resize.disconnect();
      },
      { once: true },
    );
  }
  function paint(): void {
    if (signal.aborted || !form.isConnected) return;
    if (field) field.value = JSON.stringify(draft.skills);
    const title = draft.skills.length
      ? `Skills (${String(draft.skills.length)})`
      : "Skills";
    if (label) label.textContent = title;
    const unavailable: SkillSelection[] = [];
    const available: SkillSelection[] = [];
    for (const skill of draft.skills) {
      (catalog && !known.has(skill.id) ? unavailable : available).push(skill);
    }
    trigger?.classList.toggle("has-unavailable", unavailable.length > 0);
    trigger?.setAttribute(
      "aria-label",
      unavailable.length
        ? `Skills (${String(draft.skills.length)}, unavailable)`
        : title,
    );
    if (chips) {
      const focused =
        document.activeElement instanceof HTMLElement
          ? document.activeElement.dataset["removeSkillId"]
          : undefined;
      chips.replaceChildren(
        ...unavailable.map((skill) => chip(skill, true)),
        ...available.map((skill) => chip(skill, false)),
      );
      chips.hidden = draft.skills.length === 0;
      if (focused)
        [...chips.querySelectorAll("button")]
          .find((button) => button.dataset["removeSkillId"] === focused)
          ?.focus();
      syncChipOverflow();
    }
    paintOptions();
  }
  function paintOptions(): void {
    for (const old of results?.querySelectorAll("[data-selected-only]") ?? [])
      old.remove();
    for (const skill of draft.skills) {
      if (known.has(skill.id)) continue;
      const row = document.createElement("button");
      row.type = "button";
      row.className = "menu-item composer-skill-option";
      row.classList.toggle("composer-skill-unavailable", catalog !== undefined);
      row.dataset["selectedOnly"] = "";
      row.setAttribute("role", "option");
      row.dataset["skillId"] = skill.id;
      row.dataset["skillName"] = skill.name;
      row.dataset["skillSearch"] = skill.name;
      const check = document.createElement("span");
      check.className = "composer-skill-check";
      const name = document.createElement("span");
      name.className = "composer-skill-label";
      name.textContent = skill.name;
      name.title = skill.name;
      const note = document.createElement("span");
      note.className = "composer-skill-unavailable-note";
      note.textContent = catalog
        ? "Unavailable · select to remove"
        : "Selected · select to remove";
      row.append(check, name, note);
      results?.append(row);
    }
    const needle = filter?.value.trim().toLocaleLowerCase() ?? "";
    let shown = 0;
    for (const row of rows()) {
      const selected = draft.skills.some(
        (skill) => skill.id === row.dataset["skillId"],
      );
      row.setAttribute("aria-selected", String(selected));
      const check = row.firstElementChild;
      if (check instanceof HTMLElement) {
        check.className = selected
          ? "composer-skill-check"
          : "composer-model-check-space";
        check.textContent = selected ? "✓" : "";
      }
      row.hidden = !(row.dataset["skillSearch"] ?? "")
        .toLocaleLowerCase()
        .includes(needle);
      if (!row.hidden) shown += 1;
    }
    const empty = results?.querySelector<HTMLElement>(".composer-skills-empty");
    if (empty && empty.textContent === "No skills found")
      empty.hidden = shown > 0 || needle !== "";
    results?.querySelector(".composer-skills-no-match")?.remove();
    if (shown === 0 && needle !== "") {
      const none = document.createElement("div");
      none.className = "composer-skills-empty composer-skills-no-match";
      none.textContent = "No matching skills";
      results?.append(none);
    }
  }
  function replace(skills: SkillSelection[]): void {
    draft.skills = uniqueSkills(skills);
    saveDraftLater(draft);
    draftChanged(draft, "skills");
  }
  onDraftChange(
    draft,
    "skills",
    () => {
      paint();
      if (draft.skills.length && !catalog) void load();
      changed();
    },
    signal,
  );

  function load(): Promise<void> | undefined {
    if (!pending && (!catalog || Date.now() - loadedAt >= 10_000)) {
      pending = fetchCatalog().finally(() => {
        pending = undefined;
      });
    }
    return pending;
  }
  async function fetchCatalog(): Promise<void> {
    if (!selector || !results || signal.aborted || !form.isConnected) return;
    if (!catalog) {
      results.innerHTML =
        '<div class="composer-skills-empty" role="status">Loading skills…</div>';
      paintOptions();
    }
    try {
      const response = await fetch(selector.dataset["skillsUrl"] ?? "", {
        signal,
      });
      if (!response.ok) throw new Error("Skill lookup failed");
      const html = await response.text();
      if (signal.aborted || !form.isConnected) return;
      const fragment = document.createElement("div");
      fragment.innerHTML = html;
      const list = fragment.querySelector(".composer-skills-list");
      if (!list) throw new Error("Missing skills list");
      results.replaceChildren(...list.childNodes);
      catalog = rows().map((row) => ({
        id: row.dataset["skillId"] ?? "",
        name: row.dataset["skillName"] ?? "",
        description: row.dataset["skillDescription"] ?? "",
        manual: row.querySelector(".composer-command-manual") !== null,
      }));
      known = new Set(catalog.map((skill) => skill.id));
      loadedAt = Date.now();
      paint();
    } catch {
      if (catalog || signal.aborted || !form.isConnected) return;
      results.innerHTML =
        '<div class="composer-skills-empty" role="status">Could not load skills. Close and reopen to retry.</div>';
      paint();
    }
  }
  menu?.addEventListener(
    "toggle",
    (event) => {
      const open = event.newState === "open";
      trigger?.setAttribute("aria-expanded", String(open));
      if (open) {
        void load();
        filter?.focus();
      } else if (filter) {
        filter.value = "";
        paintOptions();
      }
    },
    { signal },
  );
  filter?.addEventListener("input", paintOptions, { signal });
  filter?.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Enter") {
        // Search is inside the composer form; even IME confirmation must not submit it.
        event.preventDefault();
      } else if (event.key === "Escape") {
        event.preventDefault();
        menu?.hidePopover();
        trigger?.focus();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const visible = rows().filter((row) => !row.hidden);
        const target = event.key === "ArrowDown" ? visible[0] : visible.at(-1);
        if (target) {
          event.preventDefault();
          target.focus();
        }
      }
    },
    { signal },
  );
  results?.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof HTMLElement)) return;
      const row = event.target.closest<HTMLElement>("[data-skill-id]");
      if (!row || !results.contains(row)) return;
      const id = row.dataset["skillId"] ?? "";
      const existing = draft.skills.find((skill) => skill.id === id);
      replace(
        existing
          ? draft.skills.filter((skill) => skill.id !== id)
          : [...draft.skills, { id, name: row.dataset["skillName"] ?? "" }],
      );
    },
    { signal },
  );
  results?.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        menu?.hidePopover();
        trigger?.focus();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const visible = rows().filter((row) => !row.hidden);
      const index =
        event.target instanceof HTMLElement
          ? visible.indexOf(event.target)
          : -1;
      const next = visible[index + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        event.preventDefault();
        next.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        filter?.focus();
      }
    },
    { signal },
  );

  chips?.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLButtonElement>(
        "[data-remove-skill-id]",
      );
      if (!button) return;
      const index = [...chips.querySelectorAll("button")].indexOf(button);
      if (index < 0) return;
      replace(
        draft.skills.filter(
          (skill) => skill.id !== button.dataset["removeSkillId"],
        ),
      );
      const remaining = chips.querySelectorAll("button");
      (
        remaining[index] ??
        remaining[index - 1] ??
        form.querySelector<HTMLElement>("#composer-text")
      )?.focus();
    },
    { signal },
  );

  const seen = new WeakSet<Element>();
  const drain = (): void => {
    if (signal.aborted) return;
    const area = form.querySelector<HTMLTextAreaElement>("#composer-text");
    if (area?.hasAttribute("data-restored-skills") && !seen.has(area)) {
      seen.add(area);
      replace(parse(area.dataset["restoredSkills"]));
    }
  };
  document.body.addEventListener("htmx:after:settle", drain, { signal });
  const initialArea = form.querySelector("#composer-text");
  if (initialArea) seen.add(initialArea);
  drain();
  paint();
  if (draft.skills.length) void load();
  return {
    get catalog() {
      return catalog;
    },
    load,
    selectedIds: () => new Set(draft.skills.map((skill) => skill.id)),
    add(skill) {
      if (!draft.skills.some((selected) => selected.id === skill.id))
        replace([...draft.skills, skill]);
    },
    count: () => draft.skills.length,
    restore: replace,
  };
}
