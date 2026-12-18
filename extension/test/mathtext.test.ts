import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/shared/markdown';
import { looksLikeTex, texBody, texToText } from '../src/shared/mathtext';

describe('inline TeX as readable text', () => {
  it('handles what the recording showed in the selection and the answer', () => {
    expect(texToText('We suspect that for large values of $d_{k}$ , the dot products grow large')).toBe(
      'We suspect that for large values of dₖ , the dot products grow large',
    );
    expect(texToText('With $d_k = 64$ (the paper\'s value), scores are around $\\pm 8$.')).toBe(
      "With dₖ = 64 (the paper's value), scores are around ±8.",
    );
    expect(texToText('the typical score is about $\\sqrt{d_k}$. Dividing by $\\sqrt{d_k}$ brings')).toBe(
      'the typical score is about √dₖ. Dividing by √dₖ brings',
    );
    expect(texToText('the components of $q$ and $k$ are independent with mean $0$ and variance $1$')).toBe(
      'the components of q and k are independent with mean 0 and variance 1',
    );
    expect(texToText('their dot product, $q\\cdot k=\\sum_{i=1}^{d_k}q_{i}k_{i}$, has mean $0$')).toBe(
      'their dot product, q·k=Σᵢ₌₁^dₖqᵢkᵢ, has mean 0',
    );
  });

  it('covers fractions, roots, scripts, Greek letters and operators', () => {
    expect(texBody('\\mathrm{softmax}(\\frac{QK^T}{\\sqrt{d_k}})V')).toBe('softmax(QKᵀ/√dₖ)V');
    expect(texBody('\\frac{1}{\\sqrt{d_k}}')).toBe('1/√dₖ');
    expect(texBody('d_{model}=512')).toBe('d_model=512');
    expect(texBody('x^{n+1}')).toBe('xⁿ⁺¹');
    expect(texBody('W_i^Q \\in \\mathbb{R}^{d_{\\text{model}} \\times d_k}')).toBe('Wᵢ^Q ∈ ℝ^(d_model × dₖ)');
    expect(texBody('\\alpha \\leq \\beta, \\; \\lambda \\to \\infty')).toBe('α ≤ β, λ → ∞');
    expect(texBody('\\left( a - b \\right)')).toBe('( a − b )');
  });

  it('leaves prose with dollar amounts alone', () => {
    expect(texToText('It costs $5 and $10 per month.')).toBe('It costs $5 and $10 per month.');
    expect(texToText('Prices: $5, $6.')).toBe('Prices: $5, $6.');
    expect(looksLikeTex('5 and ')).toBe(false);
    expect(looksLikeTex('d_k')).toBe(true);
    expect(texToText('Escaped \\$ stays.')).toBe('Escaped \\$ stays.');
  });

  it('accepts \\( \\) and $$ $$ too', () => {
    expect(texToText('so \\(x^2\\) grows')).toBe('so x² grows');
    expect(texToText('$$\\sum_i x_i$$')).toBe('Σᵢ xᵢ');
  });

  it('applies in rendered answers, but not inside code spans or blocks', () => {
    const frag = renderMarkdown(document, 'Scores near $\\pm 8$ for **$d_k = 64$**; `$d_k$` stays.\n\n```\n$x_i$\n```');
    const p = frag.querySelector('p')!;
    expect(p.textContent).toBe('Scores near ±8 for dₖ = 64; $d_k$ stays.');
    expect(p.querySelector('strong')!.textContent).toBe('dₖ = 64');
    expect(frag.querySelector('pre')!.textContent).toBe('$x_i$');
  });
});
