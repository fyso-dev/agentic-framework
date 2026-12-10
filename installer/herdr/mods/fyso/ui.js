// Fyso design-system primitives for the Herdr mod (docs/herdr-shell.md#design).
// Every colour comes from the theme (themes/fyso-dark.json, fyso-light.json) so the same
// code draws both appearances. Sizes follow the approved artboards.
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";

export const MONO = "Geist Mono";

/** A Lucide icon from mods/fyso/icons, tinted with `color`. */
export function icon(name, size, color) {
  return svg(`mods/fyso/icons/${name}.svg`).size(size).flex_none().text_color(color);
}

/** Monospace text. */
export function mono(el) {
  return el.font_family(MONO);
}

/** Tone colours: text and the 12% tinted background of a badge. */
export function tone(t, name) {
  const base = { success: [t.ansi2, t.done], warning: [t.ansi3, t.working], danger: [t.ansi1, t.blocked],
    info: [t.ansi4, t.ansi4], violet: [t.ansi5, t.accent], neutral: [t.muted, t.muted] }[name] ?? [t.muted, t.muted];
  return { fg: base[0], dot: base[1], bg: `${base[1]}1F` };
}

/** Pill badge with a dot. `live` pulses the dot natively. */
export function badge(t, label, name = "neutral", live = false) {
  const c = tone(t, name);
  const dot = div().size(6).flex_none().rounded_full().bg(c.dot);
  return h_flex().h(20).px(10).gap(6).flex_none().items_center().rounded_full().bg(c.bg)
    .text_size(11).font_medium().text_color(c.fg)
    .child(live ? dot.loop("opacity", { from: 0.35, to: 1, period: 1200 }) : dot)
    .child(label);
}

/** Keyboard key hint. */
export function kbd(t, label) {
  return mono(div()).flex_none().h(19).px(6).flex().items_center().rounded(5).bg(t.raised)
    .border_1().border_color(t.input).text_size(10).text_color(t.muted).child(label);
}

/**
 * Button. variant: solid | violet | secondary | ghost | outline | destructive.
 * size: sm (28 high, 12px) | xs (22 high, 11px) | md (33 high, 13px).
 */
export function button(t, id, { label, icon: glyph, variant = "secondary", size = "sm", onClick, disabled = false, tooltip, leading }) {
  const dims = { md: [33, 14, 13, 15], sm: [28, 10, 12, 14], xs: [22, 8, 11, 12] }[size];
  const skin = {
    solid: { bg: t.solid, fg: t.solid_foreground, hover: t.solid, bd: t.solid },
    violet: { bg: t.accent, fg: t.accent_foreground, hover: t.accent, bd: t.accent },
    secondary: { bg: t.raised, fg: t.foreground, hover: t.hover, bd: t.input },
    ghost: { bg: "#00000000", fg: size === "xs" ? t.muted : t.foreground, hover: t.hover, bd: "#00000000" },
    outline: { bg: "#00000000", fg: t.foreground, hover: t.hover, bd: t.input },
    destructive: { bg: t.blocked, fg: "#FFFFFF", hover: t.blocked, bd: t.blocked },
  }[variant];
  const el = h_flex().id(id).h(dims[0]).px(dims[1]).gap(6).flex_none().items_center().justify_center().rounded(8)
    .border_1().border_color(skin.bd).bg(skin.bg).text_size(dims[2]).font_medium().text_color(skin.fg);
  if (disabled) el.opacity(0.45);
  else {
    el.cursor_pointer();
    if (variant === "solid" || variant === "violet" || variant === "destructive") el.hover((s) => s.opacity(0.9));
    else el.hover((s) => s.bg(skin.hover));
    if (onClick) el.on_click(onClick);
  }
  if (tooltip) el.tooltip(tooltip);
  if (leading) el.child(leading);
  if (glyph) el.child(icon(glyph, dims[3], skin.fg));
  if (label !== undefined) el.child(label);
  return el;
}

/** Card: surface fill, hairline border, radius 10, no shadow. */
export function card(t, id) {
  return v_flex().id(id).min_w(0).rounded(10).border_1().border_color(t.border).bg(t.surface);
}

/** Card header: title and subtitle, optional trailing element. */
export function cardHead(t, title, subtitle, trailing) {
  const head = h_flex().flex_none().px(16).py(10).gap(12).items_center().justify_between()
    .child(v_flex().min_w(0).gap(2)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).truncate().child(title))
      .when(Boolean(subtitle), (el) => el.child(div().text_size(12).text_color(t.muted).truncate().child(subtitle))));
  if (trailing) head.child(trailing);
  return head;
}

/** A 1px inner divider. */
export function rule(t) {
  return div().h(1).w_full().flex_none().bg(t.border);
}

/** Uppercase eyebrow label (GPUI has no letter-spacing, so it stays tight). */
export function eyebrow(t, label, color) {
  return div().text_size(11).font_semibold().text_color(color ?? t.muted).child(String(label).toUpperCase());
}

/** Bot mascot from a written asset path, else a tinted circle with the initial. */
export function mascot(t, path, name, size, tint) {
  if (path) return image(path).w(size).h(size).flex_none();
  return div().size(size).flex_none().flex().items_center().justify_center().rounded_full()
    .bg(tint ?? t.raised).text_size(Math.round(size * 0.5)).font_semibold().text_color(tint ? "#FFFFFF" : t.muted)
    .child(Array.from(name ?? "?")[0]?.toUpperCase() ?? "?");
}

/** Violet-soft rounded square holding mono initials (agent chips, environment mark). */
export function chip(t, label, size = 22) {
  return mono(div()).size(size).flex_none().flex().items_center().justify_center().rounded(5)
    .bg(t.selected).text_size(Math.max(9, Math.round(size * 0.42))).font_semibold().text_color(t.ansi5).child(label);
}

/** Status dot, optionally pulsing. */
export function dot(color, size = 6, live = false) {
  const el = div().size(size).flex_none().rounded_full().bg(color);
  return live ? el.loop("opacity", { from: 0.35, to: 1, period: 1200 }) : el;
}

/**
 * The header every screen starts with (as Inicio): environment eyebrow, 22 px title, subtitle and
 * the page's actions on the right. `actions` is an array of elements built with `button`.
 */
export function pageHeader(t, { eyebrow: label, title, subtitle, actions = [], back }) {
  return h_flex().w_full().gap(16).items_end().justify_between()
    .child(v_flex().min_w(0).gap(4)
      .when(Boolean(back), (el) => el.child(back))
      .child(mono(div()).text_size(11).font_medium().text_color(t.muted).child(String(label).toUpperCase()))
      .child(div().text_size(22).font_semibold().text_color(t.foreground).child(title))
      .when(Boolean(subtitle), (el) => el.child(div().text_size(13).text_color(t.muted).child(subtitle))))
    .child(h_flex().gap(8).flex_none().items_center().children(actions));
}

/** Filter pills: `items` = [{id, label, count?}]; the active one is violet-soft. */
export function tabsRow(t, id, items, active, onSelect) {
  return h_flex().id(id).gap(6).items_center().flex_wrap().children(items.map((item) => {
    const on = item.id === active;
    return h_flex().id(`${id}-${item.id}`).h(26).px(10).gap(6).items_center().rounded_full().cursor_pointer()
      .border_1().border_color(on ? t.accent : t.input).bg(on ? t.selected : "#00000000")
      .hover((s) => s.bg(on ? t.selected : t.hover)).on_click((_e, cx) => onSelect(item.id, cx))
      .text_size(12).font_medium().text_color(on ? t.foreground : t.muted)
      .child(item.label)
      .when(item.count !== undefined && item.count !== null, (el) => el.child(mono(div()).text_size(11).text_color(on ? t.ansi5 : t.dim).child(String(item.count))));
  }));
}

/** A text field in the shell's frame: `state` is a retained InputState (`view.field`). */
export function searchField(t, state, { width, glyph = "search", height = 30 } = {}) {
  const box = h_flex().h(height).px(10).gap(8).items_center().rounded(8).bg(t.surface).border_1().border_color(t.input)
    .child(icon(glyph, 14, t.muted))
    .child(state.__stub ? div().flex_1() : Input.new(state).flex_1().min_w(0).h_full().text_size(13).text_color(t.foreground));
  return width ? box.w(width).flex_none() : box.flex_1().min_w(120);
}

/** A labelled field row for forms: caption above, control below. */
export function formRow(t, label, control, hint) {
  return v_flex().gap(4).min_w(0)
    .child(eyebrow(t, label))
    .child(control)
    .when(Boolean(hint), (el) => el.child(div().text_size(11).text_color(t.muted).child(hint)));
}

/** An input in a bordered frame (not the search look): for forms. */
export function inputBox(t, state, { height = 32 } = {}) {
  return h_flex().h(height).px(10).items_center().rounded(8).bg(t.surface).border_1().border_color(t.input)
    .child(state.__stub ? div().flex_1() : Input.new(state).flex_1().min_w(0).h_full().text_size(13).text_color(t.foreground));
}

/**
 * A modal over the whole tab: a veil and a centered card. Build it from the page's `modal()` hook
 * (main.js places it above the scroll area). `body` is an element; `actions` an array of buttons.
 */
export function modal(t, { id, title, subtitle, body, actions = [], width = 560, onClose }) {
  const card_ = v_flex().id(`${id}-card`).w(width).max_w_full().max_h_full().rounded(12).border_1().border_color(t.input).bg(t.popover)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .child(v_flex().flex_none().px(20).pt(16).pb(10).gap(2)
      .child(div().text_size(16).font_semibold().text_color(t.foreground).child(title))
      .when(Boolean(subtitle), (el) => el.child(div().text_size(12).text_color(t.muted).child(subtitle))))
    .child(v_flex().id(`${id}-body`).flex_1().min_h(0).px(20).pb(12).overflow_y_scrollbar().child(body))
    .child(h_flex().flex_none().px(20).py(12).gap(8).justify_end().items_center().border_t(1).border_color(t.border).children(actions));
  return h_flex().id(id).absolute().top(0).left(0).size_full().items_center().justify_center().p(24).bg("#000000A0")
    .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onClose?.(cx); })
    .child(card_);
}

/** Badge tone and pulse of each sub-agent state word (lib.js `subagentState`). */
const SUBAGENT_TONES = {
  working: ["warning", true], running: ["info", true], blocked: ["danger", false], error: ["danger", false],
  failed: ["danger", false], done: ["success", false], finished: ["success", false], idle: ["neutral", false],
  removed: ["neutral", false],
};

/**
 * A sub-agent, read-only: its name, machine, localized state and its last screen lines (`lines`),
 * or `note` while there is nothing to show. No controls: it never takes the keyboard.
 */
export function subagentCard(t, id, { name, machine, state, stateLabel, lines, note, width = 300 }) {
  const [toneName, live] = SUBAGENT_TONES[state] ?? ["neutral", false];
  const body = lines?.length
    ? lines.map((line, i) => mono(div()).id(`${id}-l${i}`).h(16).flex_none().truncate().text_size(11.5).text_color(t.muted).child(line || " "))
    : [div().text_size(12).text_color(t.dim).child(note ?? "")];
  return card(t, id).w(width).h_full().flex_none().overflow_hidden()
    .child(h_flex().flex_none().h(34).px(12).gap(8).items_center().border_b(1).border_color(t.border)
      .child(icon(machine ? "server" : "bot", 14, t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(name))
      .when(Boolean(machine), (el) => el.child(mono(div()).flex_none().max_w(96).truncate().text_size(10.5).text_color(t.dim).child(machine)))
      .child(badge(t, stateLabel, toneName, live)))
    .child(v_flex().id(`${id}-out`).flex_1().min_h(0).px(12).py(8).gap(0).justify_end().overflow_hidden().children(body));
}
