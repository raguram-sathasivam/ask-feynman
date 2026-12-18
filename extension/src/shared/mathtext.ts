// Turns the simple inline TeX that pages and answers carry ("$d_{k}$",
// "$\sqrt{d_k}$", "$q\cdot k$") into readable text ("dₖ", "√dₖ", "q·k").
// It is a display aid, not a TeX engine: it covers subscripts, superscripts,
// fractions, roots, common operators and Greek letters, and leaves anything
// it does not know as plain text without the backslash noise. The result is
// only ever set with textContent.

const SYMBOLS: Record<string, string> = {
  cdot: '·', times: '×', div: '÷', pm: '±', mp: '∓', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
  approx: '≈', sim: '∼', equiv: '≡', propto: '∝', infty: '∞', to: '→', rightarrow: '→', leftarrow: '←',
  Rightarrow: '⇒', mapsto: '↦', sum: 'Σ', prod: 'Π', int: '∫', partial: '∂', nabla: '∇', in: '∈', notin: '∉',
  subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩', forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨',
  ldots: '…', dots: '…', cdots: '⋯', top: 'ᵀ', circ: '∘', odot: '⊙', oplus: '⊕', otimes: '⊗', prime: '′',
  langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', mid: '|', vert: '|', Vert: '‖',
  log: 'log', exp: 'exp', max: 'max', min: 'min', arg: 'arg', argmax: 'argmax', argmin: 'argmin', softmax: 'softmax',
  sin: 'sin', cos: 'cos', tanh: 'tanh', lim: 'lim',
};
const GREEK =
  'alpha α beta β gamma γ delta δ epsilon ε varepsilon ε zeta ζ eta η theta θ vartheta ϑ iota ι kappa κ lambda λ mu μ nu ν xi ξ pi π rho ρ sigma σ tau τ upsilon υ phi φ varphi φ chi χ psi ψ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Phi Φ Psi Ψ Omega Ω'.split(' ');
for (let i = 0; i < GREEK.length; i += 2) SYMBOLS[GREEK[i]] = GREEK[i + 1];

const SUB: Record<string, string> = Object.fromEntries(
  [...'0123456789+-=()aehijklmnoprstuvx'].map((c, i) => [c, '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ'[i]]),
);
const SUP: Record<string, string> = Object.fromEntries(
  [...'0123456789+-=()abcdefghijklmnoprstuvwxyzTV'].map((c, i) => [c, '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻᵀⱽ'[i]]),
);
const BLACKBOARD: Record<string, string> = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', E: '𝔼', P: 'ℙ' };
SUP['∗'] = '*';
SUP['*'] = '*';
SUP['′'] = '′';

/** Reads a {group} or a single token starting at i; returns [text, next index]. */
function arg(s: string, i: number): [string, number] {
  while (s[i] === ' ') i++;
  if (s[i] === '{') {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === '{') depth++;
      else if (s[j] === '}' && --depth === 0) return [s.slice(i + 1, j), j + 1];
    }
    return [s.slice(i + 1), s.length];
  }
  if (s[i] === '\\') {
    const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i));
    if (m) return [m[0], i + m[0].length];
  }
  return [s[i] ?? '', i + 1];
}

const simple = (t: string) => /^√?[\p{L}\p{N}.′]+$/u.test(t);
// Relations and operators that read better with a space on each side.
const SPACED = new Set(['leq', 'le', 'geq', 'ge', 'neq', 'ne', 'approx', 'equiv', 'sim', 'propto', 'to', 'rightarrow', 'leftarrow', 'Rightarrow', 'mapsto', 'in', 'notin', 'subset', 'subseteq', 'times']);
const wrapIf = (t: string) => (simple(t) ? t : `(${t})`);

function script(t: string, map: Record<string, string>, mark: string): string {
  const chars = [...t];
  if (chars.length && chars.every((c) => map[c] !== undefined)) return chars.map((c) => map[c]).join('');
  return mark === '_' && simple(t) ? `_${t}` : `${mark}${wrapIf(t)}`;
}

/** Converts the inside of one $…$ to readable text. */
export function texBody(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') {
      const m = /^\\([A-Za-z]+|.)/.exec(src.slice(i));
      if (!m) {
        i++;
        continue;
      }
      const name = m[1];
      i += m[0].length;
      // As in TeX, spaces after a control word only end the word.
      if (/^[A-Za-z]/.test(name)) while (src[i] === ' ') i++;
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const [a, j] = arg(src, i);
        const [b, k] = arg(src, j);
        i = k;
        out += `${wrapIf(texBody(a))}/${wrapIf(texBody(b))}`;
      } else if (name === 'mathbb') {
        const [a, j] = arg(src, i);
        i = j;
        out += [...a].map((ch) => BLACKBOARD[ch] ?? ch).join('');
      } else if (name === 'sqrt') {
        const [a, j] = arg(src, i);
        i = j;
        out += `√${wrapIf(texBody(a))}`;
      } else if (/^(mathrm|text|textrm|mathbf|mathit|mathsf|mathtt|mathcal|mathfrak|mathscr|operatorname|boldsymbol|bm|hat|bar|tilde|vec|overline|widetilde|widehat)$/.test(name)) {
        const [a, j] = arg(src, i);
        i = j;
        out += texBody(a);
      } else if (/^(left|right|big|Big|bigg|Bigg|displaystyle|textstyle|limits|nolimits)$/.test(name)) {
        // sizing only
      } else if (/^[,;:! ]$/.test(name) || name === 'quad' || name === 'qquad') {
        out += ' ';
      } else if (/^[{}$%&#_|]$/.test(name)) {
        out += name;
      } else if (SPACED.has(name)) {
        out += ` ${SYMBOLS[name]} `;
      } else {
        out += SYMBOLS[name] ?? name;
      }
    } else if (c === '_' || c === '^') {
      const [a, j] = arg(src, i + 1);
      i = j;
      out += script(texBody(a), c === '_' ? SUB : SUP, c);
    } else if (c === '{' || c === '}') {
      i++;
    } else if (c === '~') {
      out += ' ';
      i++;
    } else {
      out += c === '-' ? '−' : c === '*' ? '∗' : c;
      i++;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

// $…$ (or $$…$$) with no space just inside the dollars, or \(…\).
const INLINE = /\$\$([^$]+?)\$\$|(?<![\\$\w])\$(?![\s$])([^$\n]*?[^\s$\\])\$(?![\w$])|\\\((.+?)\\\)/g;

/** Whether a $…$ body is math rather than, say, "$5 and $". */
export function looksLikeTex(body: string): boolean {
  if (/^\s|\s$/.test(body)) return false;
  return /[\\^_{}]/.test(body) || /^[\p{L}\p{N}.,+\-=()\s′*]{1,12}$/u.test(body);
}

/** Replaces inline TeX in running text with readable symbols; other text is unchanged. */
export function texToText(s: string): string {
  return s.replace(INLINE, (whole, display: string | undefined, inline: string | undefined, paren: string | undefined) => {
    const body = display ?? inline ?? paren ?? '';
    return inline !== undefined && !looksLikeTex(body) ? whole : texBody(body);
  });
}
