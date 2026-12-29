import "./pauseMenu.css";

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

const paths = {
  star: "M20 1 26 7H33V14L39 20 33 26V33H26L20 39 14 33H7V26L1 20 7 14V7H14Z M20 5l4 11 11 4-11 4-4 11-4-11-11-4 11-4z M9 9l22 22m0-22L9 31",
  play: "M6 4v16l13-8Z",
  exit: "M10 3H4v18h6m-1-9h13l-5-5m5 5-5 5",
  next: "M9 5l7 7-7 7",
  book: "M12 6Q8 3 2 4v15q6-1 10 2 4-3 10-2V4q-6-1-10 2zm0 0v15",
  controls: "M3 5h18q2 0 2 2v10q0 2-2 2H3q-2 0-2-2V7q0-2 2-2Z M5 9h.1m3.4 0h.1m3.4 0h.1m3.4 0h.1m3.4 0h.1M5 12h.1m3.4 0h.1m3.4 0h.1m3.4 0h.1m3.4 0h.1M8 15.3h8",
  trophy: "M6 3h12v5c0 4-2 7-6 8-4-1-6-4-6-8zM6 5H2c0 5 2 7 5 7m11-7h4c0 5-2 7-5 7m-5 4v4m-4 1h8",
};

export function icon(name: keyof typeof paths): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", name === "star" ? "0 0 40 40" : "0 0 24 24");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[name]);
  if (name === "play") path.setAttribute("fill", "currentColor");
  svg.append(path);
  return svg;
}

export function menuHeader(): HTMLElement {
  const header = element("header", "arena-header");
  const brand = element("div", "arena-brand", "Bazaar");
  brand.prepend(icon("star"));
  header.append(brand);
  return header;
}

export function menuButton(label: string, className: string, action: () => void): HTMLButtonElement {
  const button = element("button", className, label);
  button.type = "button";
  button.onclick = action;
  return button;
}

export function stat(label: string, value: string | number, suffix = ""): HTMLDivElement {
  const row = element("div");
  const number = element("b", "", String(value));
  if (suffix) number.append(element("small", "", suffix));
  row.append(element("span", "", label), number);
  return row;
}

export function formatTime(seconds: number): string {
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)]
    .map(part => String(part).padStart(2, "0")).join(":");
}
