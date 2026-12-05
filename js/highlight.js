const WORDS = {
  javascript: "const let var function return if else for while class import export from new async await try catch throw of in break continue switch case default typeof".split(" "),
  python: "def return if elif else for while class import from as with try except finally lambda None True False in not and or break continue pass yield".split(" "),
  shell: "if then else fi for do done echo export cd ls case esac function local return".split(" "),
  json: [],
  html: [],
  css: [],
  plain: [],
};

function push(out, kind, text) {
  if (text) out.push({ kind, text });
}

export function tokens(text, lang) {
  const keywords = new Set(WORDS[lang] || []);
  const source = String(text || "");
  const out = [];
  let index = 0;
  while (index < source.length) {
    const rest = source.slice(index);
    const comment = rest.match(/^(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)/);
    if (comment && !(lang === "python" && comment[0].startsWith("//"))) {
      push(out, "cmt", comment[0]);
      index += comment[0].length;
      continue;
    }
    const string = rest.match(/^(?:`(?:\\.|[^`])*`|"(?:\\.|[^"\n])*"|'(?:\\.|[^'\n])*')/);
    if (string) {
      push(out, "str", string[0]);
      index += string[0].length;
      continue;
    }
    const number = rest.match(/^\b\d+(?:\.\d+)?\b/);
    if (number) {
      push(out, "num", number[0]);
      index += number[0].length;
      continue;
    }
    const word = rest.match(/^[A-Za-z_$][\w$]*/);
    if (word) {
      push(out, keywords.has(word[0]) ? "key" : "txt", word[0]);
      index += word[0].length;
      continue;
    }
    push(out, "txt", source[index]);
    index += 1;
  }
  return out;
}

export function paintCode(parent, text, lang) {
  parent.replaceChildren();
  for (const token of tokens(text, lang)) {
    if (token.kind === "txt") parent.append(document.createTextNode(token.text));
    else parent.append(Object.assign(document.createElement("span"), { className: `tok tok-${token.kind}`, textContent: token.text }));
  }
}
