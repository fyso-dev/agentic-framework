// A page an extension declares without a Herdr view (slot B, docs/extensions-contract.md §9): the
// page body is web, and Herdr has no web view, so this says so plainly and hands it to the browser.
// Once Herdr has web tabs this entry can open the page in place with no contract change.
// Route arg: `<ext>/<page>`.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, icon, mono, pageHeader } from "../ui.js";
import { localized, panelPageUrl } from "./extensions-data.js";
import { extState, sidebarEntries } from "./extensions.js";

function render(view, t, project, ctx) {
  const [ext, pageId] = String(ctx.route.arg ?? "").split("/");
  const installed = extState(project).list?.find((item) => item.id === ext);
  const page = installed?.pages.find((item) => item.id === pageId);
  const back = button(t, "extp-back", { label: `← ${view.t("navExtensions")}`, variant: "ghost", size: "xs", onClick: (_e, cx) => view.navigate(cx, project, "extensions") });
  if (!page) {
    return v_flex().w_full().gap(14).child(pageHeader(t, { eyebrow: `${view.t("environment")} · ${project.name}`, title: pageId ?? "—", back }))
      .child(div().text_size(13).text_color(t.muted).child(view.t("extp.unavailable")));
  }
  const name = localized(view.lang, page.name, page.name_i18n);
  const entry = sidebarEntries(view, project).find((e) => e.key === `${ext}/${pageId}`);
  const url = panelPageUrl(project.urls?.panel ?? project.panelUrl, ext, pageId);
  const allowed = view.allows(project, `page:extension:${ext}`);
  const counter = entry?.counter;
  return v_flex().w_full().gap(16)
    .child(pageHeader(t, { eyebrow: `${view.t("extp.eyebrow")} · ${ext}`.toUpperCase(), title: name, subtitle: installed.id, back }))
    .child(card(t, "extp-card").child(v_flex().gap(12).p(18).max_w(640)
      .child(h_flex().gap(10).items_center().child(icon("external-link", 18, t.ansi5))
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(view.t("extp.title"))))
      .child(div().text_size(13).text_color(t.muted).child(view.t("extp.body", { name })))
      .when(counter?.count > 0, (el) => el.child(h_flex().gap(8).items_center()
        .child(badge(t, view.t("extp.pending", { count: counter.count }), counter.warn ? "warning" : "info"))))
      .child(h_flex().gap(8).items_center()
        .child(button(t, "extp-open", { label: view.t("extp.open"), icon: "external-link", variant: "violet", size: "md", disabled: !allowed, onClick: () => view.openUrl(url) }))
        .child(button(t, "extp-copy", { label: view.t("extp.copy"), variant: "secondary", size: "md", onClick: () => { view.copy(url); } })))
      .child(mono(div()).text_size(11).text_color(t.dim).child(`#/extensions/${ext}/${pageId}`))
      .child(div().text_size(12).text_color(t.muted).child(view.t("extp.future")))));
}

export default {
  id: "extpage",
  icon: "puzzle",
  label: "navExtensions",
  nav: false,
  strings: "extensions",
  access: (view, project) => view.allows(project, "page:panel:apps") || sidebarEntries(view, project).length > 0,
  render,
};
