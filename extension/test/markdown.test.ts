import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/shared/markdown';

const render = (s: string) => {
  const div = document.createElement('div');
  div.appendChild(renderMarkdown(document, s));
  return div;
};

describe('safe markdown', () => {
  it('renders structure', () => {
    const d = render('## Idea\n\nThe **total** stays `level`.\n\n- one\n- two\n\n```js\nlet x = 1;\n  y();\n```');
    expect(d.querySelector('h4')!.textContent).toBe('Idea');
    expect(d.querySelector('strong')!.textContent).toBe('total');
    expect(d.querySelectorAll('li').length).toBe(2);
    expect(d.querySelector('pre code')!.textContent).toBe('let x = 1;\n  y();');
  });

  it('never creates elements from model-supplied HTML', () => {
    const d = render('<img src=x onerror="alert(1)"> <script>alert(2)</script>\n\n[click](javascript:alert(3)) <a href="https://evil">x</a>');
    expect(d.querySelector('img, script, a, iframe')).toBeNull();
    expect(d.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(d.querySelectorAll('[onerror], [href]').length).toBe(0);
  });

  it('keeps emphasis markers literal in identifiers', () => {
    const d = render('Use snake_case_name and 2*3*4.');
    expect(d.querySelector('em')).toBeNull();
  });
});
