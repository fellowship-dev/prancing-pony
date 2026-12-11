const PROPERTIES = { className: "class", href: "href", target: "target", rel: "rel", type: "type", alt: "alt", src: "src", download: "download", id: "id" };

class Node {
  parentNode = null;
  childNodes = [];
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get textContent() { return this.childNodes.map((child) => child.textContent).join(""); }
  set textContent(text) { this.replaceChildren(new Text(String(text))); }
  append(...nodes) { for (const node of nodes) this.adopt(typeof node === "string" ? new Text(node) : node, this.childNodes.length); }
  adopt(node, at) {
    if (node instanceof Fragment) { for (const child of [...node.childNodes]) this.adopt(child, at++); return; }
    node.remove();
    node.parentNode = this;
    this.childNodes.splice(at, 0, node);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1);
    this.parentNode = null;
  }
  replaceChildren(...nodes) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  replaceWith(node) {
    const parent = this.parentNode;
    if (!parent) return;
    const at = parent.childNodes.indexOf(this);
    this.remove();
    parent.adopt(node, at);
  }
}

class Text extends Node {
  constructor(data) { super(); this.data = data; }
  get textContent() { return this.data; }
  set textContent(text) { this.data = String(text); }
}

class Fragment extends Node {}

class Element extends Node {
  attributes = new Map();
  dataset = {};
  onclick = null;
  onerror = null;
  constructor(tagName, namespaceURI) { super(); this.tagName = tagName; this.namespaceURI = namespaceURI; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  removeAttribute(name) { this.attributes.delete(name); }
  click() { clicked.push(this); }
}
for (const [property, attribute] of Object.entries(PROPERTIES)) {
  Object.defineProperty(Element.prototype, property, {
    get() { return this.getAttribute(attribute) ?? ""; },
    set(value) { this.setAttribute(attribute, value); },
  });
}

export const clicked = [];

const escapeText = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttribute = (text) => escapeText(text).replace(/"/g, "&quot;");

export function html(node) {
  if (node instanceof Text) return escapeText(node.data);
  const inside = node.childNodes.map(html).join("");
  if (!(node instanceof Element)) return inside;
  const named = [...node.attributes].map(([name, value]) => [name, ' ' + name + '="' + escapeAttribute(value) + '"']);
  if (node.onclick) named.push(["onclick", " onclick"]);
  const attributes = named.sort(([one], [other]) => (one < other ? -1 : one > other ? 1 : 0)).map(([, written]) => written).join("");
  return node.tagName === "img" ? `<img${attributes}>` : `<${node.tagName}${attributes}>${inside}</${node.tagName}>`;
}

export const observers = [];
class Observer {
  constructor(seen, options) { this.seen = seen; this.options = options; this.watched = new Set(); observers.push(this); }
  observe(target) { this.watched.add(target); }
  unobserve(target) { this.watched.delete(target); }
  disconnect() { this.watched.clear(); }
  comeIntoView() { this.seen([...this.watched].map((target) => ({ isIntersecting: true, target })), this); }
}

export const document = {
  createElement: (tag) => new Element(tag, "http://www.w3.org/1999/xhtml"),
  createElementNS: (namespace, tag) => new Element(tag, namespace),
  createTextNode: (data) => new Text(String(data)),
  createDocumentFragment: () => new Fragment(),
};

export const inner = (node) => node.childNodes.map(html).join("");

export function find(node, tagName) {
  if (node.tagName === tagName) return node;
  for (const child of node.childNodes) { const found = find(child, tagName); if (found) return found; }
  return null;
}

export function holder(...nodes) {
  const box = document.createElement("div");
  box.append(...nodes);
  return box;
}

const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
set("document", document);
set("IntersectionObserver", Observer);
set("location", new URL("https://page.test/"));
