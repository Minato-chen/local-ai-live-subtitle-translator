(function (root, factory) {
  const shared = typeof module === "object" && module.exports ? require("./shared.js") : root.SubtitleShared;
  const api = factory(shared);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.WebTranslateLib = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (shared) {
  const BLOCK_TAGS = new Set([
    "P", "H1", "H2", "H3", "H4", "H5", "H6",
    "LI", "BLOCKQUOTE", "DD", "DT", "FIGCAPTION", "TD", "TH", "SUMMARY"
  ]);

  // Candidates for container elements that often hold independent leaf text paragraphs.
  // Keep inline tags like SPAN out so inline styling/links inside <p> never split or suppress the parent paragraph.
  const LEAF_CONTAINER_TAGS = new Set([
    "DIV", "SECTION", "ARTICLE", "ASIDE", "LABEL", "HEADER", "FOOTER"
  ]);

  const MAIN_CONTENT_SELECTOR = [
    "main",
    "article",
    "[role='main']",
    "[role='article']",
    ".article-body",
    ".article-content",
    ".post-content",
    ".entry-content",
    ".markdown-body",
    "#main-content",
    "#content"
  ].join(", ");

  const CHROME_NON_HEADER_SELECTOR = [
    "footer",
    "aside",
    "[role='banner']",
    "[role='contentinfo']",
    "[role='complementary']",
    "[role='navigation']"
  ].join(", ");

  const BODY_PROSE_TAGS = new Set(["P", "H1", "H2", "H3", "BLOCKQUOTE", "FIGCAPTION"]);

  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "CODE", "PRE", "KBD", "SAMP", "VAR",
    "TEXTAREA", "INPUT", "SELECT", "BUTTON", "SVG", "MATH", "CANVAS",
    "VIDEO", "AUDIO", "IFRAME", "OBJECT", "EMBED", "NAV"
  ]);

  const SKIP_SELECTOR = [
    "#nf-zh-overlay",
    "#lai-web-translator-root",
    "[data-lai-bilingual]",
    "[contenteditable='true']",
    "[contenteditable='']",
    "[translate='no']",
    ".notranslate",
    ".html5-video-player",
    ".watch-video",
    ".nf-player-container",
    // Interactive controls & input fields: never inject bilingual badges inside or adjacent to them
    "button",
    "[role='button']",
    "[role='tab']",
    "[role='menuitem']",
    "[role='checkbox']",
    "[role='switch']",
    "[role='radio']",
    "input",
    "textarea",
    "select",
    ".btn",
    "[class*='button']",
    "[class*='Button']",
    "[class*='input-wrapper']",
    "[class*='InputWrapper']",
    "[class*='text-field']",
    "[class*='TextField']"
  ].join(", ");

  function normalizeWebSelection(value, maxLength = 2000) {
    const text = String(value || "")
      .replace(/\r\n/g, "\n")
      .replace(/([a-zA-Z])-\s*\n\s*([a-z])/g, "$1$2")
      .replace(/([^\n])\n(?=[a-zA-Z0-9(\["'“‘\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu, "$1 ")
      .replace(/[ \t\f\v]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!text || text.length > maxLength) return "";
    return text;
  }

  function classifySelection(rawText) {
    const text = normalizeWebSelection(rawText, 2000);
    if (!text || !/[\p{L}\p{N}]/u.test(text)) {
      return { kind: "", text: "" };
    }
    const singleLine = !/\n/.test(text);
    const shortTerm = shared ? shared.normalizeSelection(text, 80) : text;
    if (singleLine && shortTerm && shared && !shared.selectionIssue(shortTerm, "auto")) {
      return { kind: "lookup", text: shortTerm };
    }
    return { kind: "translate", text };
  }

  function extractSentenceFromText(fullText, selectedTerm, maxLength = 400) {
    const cleanFull = String(fullText || "")
      .replace(/([a-zA-Z])-\s+([a-z])/g, "$1$2")
      .replace(/\s+/g, " ")
      .trim();
    const cleanTerm = String(selectedTerm || "").replace(/\s+/g, " ").trim();
    if (!cleanFull) return cleanTerm.slice(0, maxLength);
    if (!cleanTerm) return cleanFull.slice(0, maxLength);

    const index = cleanFull.toLowerCase().indexOf(cleanTerm.toLowerCase());
    if (index < 0) return cleanFull.slice(0, maxLength);

    const boundary = /[.!?。！？；;\n]/u;
    let start = index;
    while (start > 0 && !boundary.test(cleanFull[start - 1])) {
      start--;
    }
    let end = index + cleanTerm.length;
    while (end < cleanFull.length && !boundary.test(cleanFull[end])) {
      end++;
    }
    if (end < cleanFull.length && boundary.test(cleanFull[end])) {
      end++;
    }

    const sentence = cleanFull.slice(start, end).trim();
    if (!sentence) return cleanFull.slice(0, maxLength);
    if (sentence.length <= maxLength) return sentence;

    const relativePos = Math.max(0, index - start);
    const half = Math.floor((maxLength - cleanTerm.length) / 2);
    const sliceStart = Math.max(0, relativePos - half);
    return sentence.slice(sliceStart, sliceStart + maxLength).trim();
  }

  const FORMULA_SELECTOR = "math, mjx-container, .katex, .MathJax, .mathjax, .mwe-math-element";
  const FORMULA_HINT_RE = /\b(?:math|formula|eq(?:n|uation)?|tex|mml|latex)\b|eq\d+/i;
  const NON_FORMULA_IMG_RE = /\b(?:emoji|avatar|icon|logo|badge|flag|thumb|sprite|social|star|arrow|check)\b/i;
  const EMOJI_ONLY_RE = /^[\p{Extended_Pictographic}\uFE0F\u200D\s]+$/u;
  const FORMULA_ALT_MATH_RE = /[=<>±×÷∑∫∂√∞∝≈≠≤≥^_]|\\[a-z]+/i;
  const TEXT_SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "CODE", "PRE"]);

  function getInlineImagePlaceholder(el) {
    if (!el || el.tagName !== "IMG") return "";
    if (el.getAttribute?.("aria-hidden") === "true") return "";
    const role = String(el.getAttribute?.("role") || "").toLowerCase();
    if (role === "presentation" || role === "none") return "";

    const src = String(el.getAttribute?.("src") || el.src || "");
    const alt = String(el.getAttribute?.("alt") || el.alt || "").trim();
    const cls = typeof el.className === "string" ? el.className : "";
    if (NON_FORMULA_IMG_RE.test(cls) || NON_FORMULA_IMG_RE.test(src) || NON_FORMULA_IMG_RE.test(alt)) {
      return "";
    }
    if (alt && EMOJI_ONLY_RE.test(alt)) {
      return "";
    }
    if (FORMULA_HINT_RE.test(cls) || FORMULA_HINT_RE.test(src) || FORMULA_HINT_RE.test(alt)) {
      return "[formula]";
    }
    if (alt && FORMULA_ALT_MATH_RE.test(alt)) {
      return "[formula]";
    }
    if (typeof el.getBoundingClientRect === "function") {
      const rect = el.getBoundingClientRect();
      const isSmallSquareIcon = rect.width <= 36 && Math.abs(rect.width - rect.height) <= 4;
      if (!isSmallSquareIcon && rect.height >= 12 && rect.height <= 90 && rect.width >= 12) {
        return "[image]";
      }
    }
    return "";
  }

  function getInlineMediaPlaceholder(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.tagName === "MATH" || el.tagName === "MJX-CONTAINER") return "[formula]";
    if (el.matches?.(FORMULA_SELECTOR)) return "[formula]";
    if (el.tagName === "IMG") return getInlineImagePlaceholder(el);
    return "";
  }

  function readCleanElementText(element) {
    if (!element) return "";
    if (!element.childNodes || element.childNodes.length === 0) {
      return String(element.textContent || "").replace(/\s+/g, " ").trim();
    }
    const parts = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) {
          parts.push(child.nodeValue || "");
        } else if (child.nodeType === 1) {
          if (child.hasAttribute?.("data-lai-bilingual")) continue;
          const placeholder = getInlineMediaPlaceholder(child);
          if (placeholder) {
            parts.push(` ${placeholder} `);
            continue;
          }
          if (child.tagName === "BR") {
            parts.push(" ");
            continue;
          }
          if (TEXT_SKIP_TAGS.has(child.tagName)) continue;
          if (child.childNodes && child.childNodes.length > 0) {
            walk(child);
          }
        }
      }
    };
    walk(element);
    return parts
      .join("")
      .replace(/\s+/g, " ")
      .replace(/\s*(\[(?:formula|image)\])\s*([,.;:!?)\]}])/g, " $1$2")
      .trim();
  }

  function splitLongTextForTranslation(rawText, maxChunkChars = 1200, maxTotalChars = 12000) {
    const clean = String(rawText || "").trim().slice(0, maxTotalChars);
    if (!clean) return [];
    if (clean.length <= maxChunkChars) return [clean];

    const sentences = clean.match(/[^.!?。！？\n]+(?:[.!?。！？]+|\n+|$)/g) || [clean];
    const chunks = [];
    let current = "";

    const pushOversized = (segment) => {
      let rest = segment.trim();
      while (rest.length > maxChunkChars) {
        let cut = rest.lastIndexOf(" ", maxChunkChars);
        if (cut < Math.floor(maxChunkChars * 0.5)) cut = maxChunkChars;
        chunks.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      if (rest) current = rest;
    };

    for (const rawSentence of sentences) {
      const sentence = rawSentence.trim();
      if (!sentence) continue;
      if (!current) {
        if (sentence.length > maxChunkChars) {
          pushOversized(sentence);
        } else {
          current = sentence;
        }
        continue;
      }
      if (current.length + 1 + sentence.length <= maxChunkChars) {
        current = `${current} ${sentence}`;
      } else {
        chunks.push(current);
        current = "";
        if (sentence.length > maxChunkChars) {
          pushOversized(sentence);
        } else {
          current = sentence;
        }
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }

  function shouldTranslateText(rawText, targetLanguage = "zh") {
    const text = String(rawText || "")
      .replace(/\[(?:formula|image)\]/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!text || text.length < 2) return false;
    const letters = (text.match(/\p{L}/gu) || []).length;
    if (letters < 2) return false;
    if (/^(?:https?:\/\/\S+|www\.\S+|\S+@\S+\.\S+)$/i.test(text)) return false;

    const han = (text.match(/\p{Script=Han}/gu) || []).length;
    const kana = (text.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) || []).length;
    const hangul = (text.match(/\p{Script=Hangul}/gu) || []).length;
    const latin = (text.match(/\p{Script=Latin}/gu) || []).length;

    if (targetLanguage === "zh") {
      if (kana === 0 && hangul === 0 && han > 0 && han / letters >= 0.65 && latin / letters < 0.25) {
        return false;
      }
    } else if (targetLanguage === "en") {
      if (han === 0 && kana === 0 && hangul === 0 && latin / letters >= 0.85) {
        return false;
      }
    } else if (targetLanguage === "ja") {
      if (kana > 0 || (han > 0 && kana / (kana + latin + 0.1) > 0.4)) {
        return false;
      }
    } else if (targetLanguage === "ko") {
      if (hangul / letters >= 0.6) {
        return false;
      }
    } else if (targetLanguage === "de" || targetLanguage === "fr" || targetLanguage === "es") {
      if (han === 0 && kana === 0 && hangul === 0 && latin / letters >= 0.85) {
        // If already western/latin text, skip if source and target are roughly same charset
        // and doesn't contain obvious non-latin
        return false;
      }
    }
    return true;
  }

  function isElementVisible(element) {
    if (!element || element.hidden) return false;
    if (typeof getComputedStyle === "function") {
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
        return false;
      }
    }
    if (typeof element.getBoundingClientRect === "function") {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
    }
    return true;
  }

  function hasNestedBlockOrSkip(element) {
    if (!element?.children) return false;
    for (const child of element.children) {
      if (child.hasAttribute?.("data-lai-bilingual")) continue;
      const tag = child.tagName;
      if (BLOCK_TAGS.has(tag) || SKIP_TAGS.has(tag)) return true;
      if (LEAF_CONTAINER_TAGS.has(tag) && child.textContent?.trim()) return true;
      if (hasNestedBlockOrSkip(child)) return true;
    }
    return false;
  }

  function hasNestedBlockCandidate(element) {
    if (!element?.children) return false;
    for (const child of element.children) {
      if (child.hasAttribute?.("data-lai-bilingual")) continue;
      if (BLOCK_TAGS.has(child.tagName)) return true;
      if (isLeafBlockCandidate(child)) return true;
      if (hasNestedBlockCandidate(child)) return true;
    }
    return false;
  }

  function isLeafBlockCandidate(element) {
    if (!element || SKIP_TAGS.has(element.tagName)) return false;
    if (BLOCK_TAGS.has(element.tagName)) return true;
    if (!LEAF_CONTAINER_TAGS.has(element.tagName)) return false;

    // Check if this container has direct meaningful text or only inline children
    if (!element.childNodes || element.childNodes.length === 0) return false;

    let hasAnyText = false;
    for (const node of element.childNodes) {
      if (node.nodeType === 3) {
        if (node.nodeValue.trim().length > 0) hasAnyText = true;
      } else if (node.nodeType === 1) {
        if (node.hasAttribute?.("data-lai-bilingual")) continue;
        const tag = node.tagName;
        if (BLOCK_TAGS.has(tag) || SKIP_TAGS.has(tag)) return false;
        // If child is a div/section etc. that itself has text or nested blocks, this parent is not a leaf
        if (LEAF_CONTAINER_TAGS.has(tag)) {
          const childText = node.textContent?.trim();
          if (childText && childText.length > 0) return false;
          if (hasNestedBlockCandidate(node)) return false;
          continue;
        }
        if (hasNestedBlockOrSkip(node)) return false;
        if (node.textContent?.trim().length > 0) hasAnyText = true;
      }
    }
    return hasAnyText;
  }

  function isChromeRegion(element) {
    if (!element?.closest) return false;
    if (element.closest(CHROME_NON_HEADER_SELECTOR)) return true;
    const header = element.closest("header");
    if (!header) return false;
    // Treat <header> inside <article>/<main> as article title/byline, not site chrome.
    return !header.closest("main, article, [role='main'], [role='article']");
  }

  function getBlockTranslationPriority(element, viewportHeight = 900) {
    const vh = Number(viewportHeight) > 0 ? Number(viewportHeight) : 900;
    const rect = typeof element?.getBoundingClientRect === "function"
      ? element.getBoundingClientRect()
      : null;
    const inViewport = Boolean(
      rect && rect.bottom > 0 && rect.top < vh && (rect.width > 0 || rect.height > 0)
    );
    const chrome = isChromeRegion(element);
    const inMain = !chrome && Boolean(element?.closest?.(MAIN_CONTENT_SELECTOR));
    const isProse = BODY_PROSE_TAGS.has(element?.tagName);

    let tier;
    if (inViewport && !chrome && (inMain || isProse)) {
      tier = 0;
    } else if (inViewport && !chrome) {
      tier = 1;
    } else if (!inViewport && !chrome && (inMain || isProse)) {
      tier = 2;
    } else if (!inViewport && !chrome) {
      tier = 3;
    } else if (inViewport) {
      tier = 4;
    } else {
      tier = 5;
    }

    let distance = 0;
    if (rect) {
      if (inViewport) {
        distance = Math.max(0, rect.top);
      } else {
        distance = rect.bottom <= 0 ? -rect.bottom : rect.top - vh;
      }
    }

    return { tier, distance, inViewport, chrome, inMain };
  }

  function collectTranslatableBlocks(root, targetLanguage = "zh", maxResults = Infinity) {
    if (!root || !root.querySelectorAll) return [];
    
    // Select standard block tags plus potential leaf containers
    const blockSelectors = [...BLOCK_TAGS].map((t) => t.toLowerCase()).join(", ");
    const containerSelectors = [...LEAF_CONTAINER_TAGS].map((t) => t.toLowerCase()).join(", ");
    const combinedSelector = `${blockSelectors}, ${containerSelectors}`;

    const candidates = root.matches?.(combinedSelector)
      ? [root, ...root.querySelectorAll(combinedSelector)]
      : [...root.querySelectorAll(combinedSelector)];

    const results = [];
    for (const element of candidates) {
      if (results.length >= maxResults) break;
      if (!element || SKIP_TAGS.has(element.tagName)) continue;
      if (element.closest?.(SKIP_SELECTOR)) continue;
      if (element.hasAttribute?.("data-lai-bilingual")) continue;

      // Strictly ignore any element that directly contains form controls (input, textarea, select, button)
      if (element.querySelector?.("input, textarea, select, button, [role='button']")) continue;

      // Ignore input labels that are tightly bound to an input field
      if (element.tagName === "LABEL" && (element.htmlFor || element.closest?.("form, fieldset, [class*='field'], [class*='form']"))) {
        // If the label is just a field title like "Email" or "Password", skip it
        const clean = readCleanElementText(element);
        if (clean.length < 30) continue;
      }

      if (BLOCK_TAGS.has(element.tagName)) {
        if (hasNestedBlockCandidate(element)) continue;
      } else if (!isLeafBlockCandidate(element)) {
        continue;
      }

      if (!isElementVisible(element)) continue;
      const text = readCleanElementText(element);
      if (!shouldTranslateText(text, targetLanguage)) continue;
      results.push(element);
    }
    return results;
  }

  return {
    BLOCK_TAGS,
    SKIP_TAGS,
    normalizeWebSelection,
    classifySelection,
    extractSentenceFromText,
    readCleanElementText,
    splitLongTextForTranslation,
    shouldTranslateText,
    getBlockTranslationPriority,
    collectTranslatableBlocks
  };
});
