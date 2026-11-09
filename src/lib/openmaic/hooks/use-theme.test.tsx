import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider, useTheme } from './use-theme';

function ThemeControl() {
  const { resolvedTheme, setTheme } = useTheme();
  return <button onClick={() => setTheme('dark')}>{resolvedTheme}</button>;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  document.documentElement.classList.remove('dark');
});

describe('document theme ownership', () => {
  it.each(['dark', 'system', null])('keeps teacher players light with saved preference %s and a dark system', (preference) => {
    if (preference) localStorage.setItem('theme', preference);
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    const preview = render(<ThemeProvider fixedTheme="light"><ThemeProvider><ThemeControl /></ThemeProvider></ThemeProvider>);
    expect(screen.getByRole('button', { name: 'light' })).toBeVisible();
    expect(document.documentElement).not.toHaveClass('dark');
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByRole('button', { name: 'light' })).toBeVisible();
    expect(localStorage.getItem('theme')).toBe(preference);
    preview.unmount();
    expect(localStorage.getItem('theme')).toBe(preference);
  });

  it('restores the student preference after closing a fixed light teacher preview', () => {
    localStorage.setItem('theme', 'dark');
    const classroom = render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    const preview = render(<ThemeProvider fixedTheme="light"><ThemeControl /></ThemeProvider>);
    expect(document.documentElement).not.toHaveClass('dark');
    preview.unmount();
    expect(document.documentElement).toHaveClass('dark');
    expect(localStorage.getItem('theme')).toBe('dark');
    classroom.unmount();
  });

  it('shares a classroom choice with nested players without remounting them', () => {
    localStorage.setItem('theme', 'light');
    render(<ThemeProvider><ThemeControl /><ThemeProvider><ThemeControl /></ThemeProvider></ThemeProvider>);
    expect(screen.getAllByRole('button', { name: 'light' })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button')[0]!);
    expect(screen.getAllByRole('button', { name: 'dark' })).toHaveLength(2);
    expect(document.documentElement).toHaveClass('dark');
  });

  it('restores the light host page after leaving a dark classroom', () => {
    localStorage.setItem('theme', 'dark');
    const classroom = render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    expect(document.documentElement).toHaveClass('dark');
    classroom.unmount();
    expect(document.documentElement).not.toHaveClass('dark');
    expect(localStorage.getItem('theme')).toBe('dark');
  });

  it('restores an existing host theme after a light resource player closes', () => {
    document.documentElement.classList.add('dark');
    localStorage.setItem('theme', 'light');
    const classroom = render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    expect(document.documentElement).not.toHaveClass('dark');
    classroom.unmount();
    expect(document.documentElement).toHaveClass('dark');
  });

  it('keeps another mounted resource player themed when the earlier player closes', () => {
    localStorage.setItem('theme', 'dark');
    const first = render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    const second = render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    first.unmount();
    expect(document.documentElement).toHaveClass('dark');
    second.unmount();
    expect(document.documentElement).not.toHaveClass('dark');
  });

  it('restores the remaining player when an overlapping light player closes', () => {
    localStorage.setItem('theme', 'dark');
    const first = render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    localStorage.setItem('theme', 'light');
    const second = render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    expect(document.documentElement).not.toHaveClass('dark');
    second.unmount();
    expect(document.documentElement).toHaveClass('dark');
    first.unmount();
    expect(document.documentElement).not.toHaveClass('dark');
  });
});

describe('classroom theme with restricted browser storage', () => {
  it('renders the classroom when preference reads are blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
    render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    expect(screen.getByRole('button', { name: 'light' })).toBeVisible();
  });

  it('keeps theme controls working when preference writes are blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Blocked', 'QuotaExceededError'); });
    render(<ThemeProvider><ThemeControl /></ThemeProvider>);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByRole('button', { name: 'dark' })).toBeVisible();
    expect(document.documentElement).toHaveClass('dark');
  });
});
