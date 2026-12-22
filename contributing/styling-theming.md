# Styling & Theming Guide

## Overview

This project uses Tailwind CSS v4 (CSS-first configuration) with Shadcn UI components, following the [design system](design-system.md). Portable palette tokens live in `packages/ui/tokens.css`; the client bridges its existing names in `apps/client/src/index.css`, which still owns app-specific tokens and font scaling. The shared package also owns primitive animations, icon-size defaults and reduced-motion guards. Client font scaling remains a host bridge. See [Shared UI Package](shared-ui.md) for ownership, portal theme containers, imports, distribution checks and release.

## Key Files

| Concept                     | Location                                                            |
| --------------------------- | ------------------------------------------------------------------- |
| Shared palette and controls | `packages/ui/` (namespaced tokens and production exports)           |
| Theme configuration         | `apps/client/src/index.css` (via `@theme inline` + `:root`/`.dark`) |
| Design system spec          | `contributing/design-system.md`                                     |
| Shadcn components           | `apps/client/src/layers/shared/ui/` (barrel export)                 |
| Animation patterns          | `contributing/animations.md`                                        |
| cn() utility                | `apps/client/src/layers/shared/lib/utils.ts`                        |
| Theme hook                  | `apps/client/src/layers/shared/model/use-theme.ts`                  |
| FilterBar UI                | `apps/client/src/layers/shared/ui/filter-bar/`                      |

## When to Use What

| Scenario                                   | Approach                                             | Why                                        |
| ------------------------------------------ | ---------------------------------------------------- | ------------------------------------------ |
| Need semantic color (background, text)     | Use tokens (`bg-background`, `text-foreground`)      | Automatic dark mode, consistent design     |
| Need arbitrary color (brand not in tokens) | Add to `@theme` in index.css                         | Reusable, theme-aware                      |
| Need conditional classes                   | Use `cn()` utility                                   | Type-safe, handles conflicts correctly     |
| Need component variants                    | Use built-in variants (`variant="secondary"`)        | Consistent API, pre-styled                 |
| Need custom component styling              | Pass `className` prop                                | Override defaults without editing source   |
| Need dark mode variant                     | Use `dark:` prefix (`dark:bg-black`)                 | Class-based, automatic toggle              |
| Need responsive design                     | Use breakpoint prefixes (`md:grid-cols-2`)           | Mobile-first, standard breakpoints         |
| Need animation                             | Use Motion library (see animations.md)               | Performance, accessibility, spring physics |
| Need complex state-dependent styles        | Use `cn()` with conditionals                         | Readable, maintainable                     |
| Need one-off styles not in design system   | Avoid if possible, or use arbitrary values sparingly | Prefer extending theme                     |

## Core Patterns

### Theme Token Ownership

The package owns portable colors, and the client keeps its existing semantic aliases. Import the package stylesheet after Tailwind, then define app-specific mappings and rules:

```css
@import 'tailwindcss';
@import '@dork-labs/ui/tailwind.css';
@custom-variant dark (&:is(.dark *));
@source '../node_modules/streamdown/dist/*.js';

@theme inline {
  --color-background: hsl(var(--background));
  --color-foreground: hsl(var(--foreground));
}

:root,
.light,
.dark {
  --background: var(--dui-background);
  --foreground: var(--dui-foreground);
}
```

Package controls use `dui-*` colors and the `dui-dark:` variant; existing client components retain their app classes. Explicit root `.light`/`.dark` choices keep the two in sync. Do not replace full-color host variables with HSL channels: embedded styling bridges the generated color names to host colors instead.

The streamdown source declaration remains required for classes the markdown renderer emits. Fonts, user font scaling, the editor's layer order and application geometry stay in the client stylesheet.

### Using Semantic Tokens

Always prefer semantic tokens over arbitrary values:

```tsx
// Component using semantic tokens
export function FeatureCard({ title, description }: FeatureCardProps) {
  return (
    <div className="bg-background text-foreground shadow-soft rounded-xl p-6">
      <h3 className="text-primary font-semibold">{title}</h3>
      <p className="text-muted-foreground text-sm">{description}</p>
    </div>
  );
}
```

### Dark Mode with Class Strategy

Dark mode uses the `useTheme` hook. The singleton theme store in `layers/shared/model/use-theme.ts` toggles the `dark` class on `<html>`. This is a Vite SPA — no `suppressHydrationWarning` or Next.js layout file needed.

```tsx
import { useTheme } from '@/layers/shared/model';

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();

  return (
    <button
      onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      className="hover:bg-muted rounded-md p-2"
    >
      {theme === 'dark' ? 'Light' : 'Dark'}
    </button>
  );
}
```

Apply dark mode variants with `dark:` prefix, but prefer semantic tokens which handle both modes automatically:

```tsx
{
  /* Prefer tokens — no dark: variant needed */
}
<div className="bg-background text-foreground">
  <p className="text-muted-foreground">Muted text</p>
</div>;

{
  /* Only use dark: when tokens don't cover the case */
}
<div className="bg-gray-100 dark:bg-gray-900">...</div>;
```

### Conditional Classes with cn()

Use `cn()` for combining base classes with conditional variants:

```typescript
import { cn } from '@/layers/shared/lib/utils'

interface ButtonProps {
  variant?: 'default' | 'outline'
  size?: 'default' | 'sm' | 'lg'
  isActive?: boolean
  className?: string
}

export function Button({ variant = 'default', size = 'default', isActive, className }: ButtonProps) {
  return (
    <button
      className={cn(
        // Base styles
        'rounded-md font-medium transition-colors',
        // Variant styles
        variant === 'default' && 'bg-primary text-primary-foreground hover:bg-primary/90',
        variant === 'outline' && 'border border-input bg-background hover:bg-muted',
        // Size styles
        size === 'default' && 'h-10 px-4 py-2',
        size === 'sm' && 'h-8 px-3 text-sm',
        size === 'lg' && 'h-12 px-6 text-lg',
        // State styles
        isActive && 'ring-2 ring-primary ring-offset-2',
        // Consumer overrides
        className
      )}
    >
      Button
    </button>
  )
}
```

### Shadcn Component Usage

Import from barrel export in `shared/ui/`:

```tsx
// Import components
import { Button } from '@/layers/shared/ui';
import { Card, CardContent, CardHeader, CardTitle } from '@/layers/shared/ui';
import { TextField, SelectField, SwitchField, SubmitButton } from '@/layers/shared/ui'; // form fields, see shared/ui/form-fields/

// Use with variants
export function Example() {
  return (
    <Card className="max-w-md">
      <CardHeader>
        <CardTitle>Card Title</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <Button variant="primary">Primary</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="destructive">Destructive</Button>
        <Button variant="link">Link</Button>
      </CardContent>
    </Card>
  );
}
```

### Responsive Design

Use Tailwind breakpoints (mobile-first):

```tsx
export function ResponsiveGrid() {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
      {/* Stacks on mobile, 2 cols on tablet, 3 cols on desktop */}
      <Card>Item 1</Card>
      <Card>Item 2</Card>
      <Card>Item 3</Card>
    </div>
  );
}

export function ResponsiveText() {
  return (
    <h1 className="text-2xl font-bold md:text-3xl lg:text-4xl">
      {/* 32px mobile, 48px tablet, 64px desktop */}
      Responsive Heading
    </h1>
  );
}
```

**Breakpoints:** `sm` (640px), `md` (768px), `lg` (1024px), `xl` (1280px), `2xl` (1536px)

### Custom Utilities (index.css)

Custom utilities are defined with Tailwind v4's `@utility` at-rule (not the v3-style `@layer utilities` block), reading shadow depth off the `--elevation-*` scale so light/dark stay in sync automatically:

```css
/* apps/client/src/index.css */
@utility shadow-soft {
  box-shadow: var(--elevation-soft);
}

@utility shadow-elevated {
  box-shadow: var(--elevation-elevated);
}

@utility shadow-floating {
  box-shadow: var(--elevation-floating);
}

@utility shadow-modal {
  box-shadow: var(--elevation-modal);
}

/* Hoverable card: lifts to the elevated shadow and firms up its border. */
@utility card-interactive {
  transition: all 150ms ease-out;
  &:hover {
    box-shadow: var(--elevation-elevated);
    border-color: hsl(var(--border) / 0.8);
  }
}
```

There is no `.glass`, `.container-narrow`, `.container-wide`, or `.container-default` utility in the client — those exist only in the marketing site's separate stylesheet (`apps/site`), which is out of scope for this guide.

Usage:

```tsx
<div className="shadow-soft rounded-xl p-6">Soft shadow</div>
<div className="card-interactive">Hover lifts card</div>
```

## Page Width

Page-level content width is a component, not a utility (DOR-1047). Routes wrap their content in `PageContainer` (`layers/shared/ui/page-container.tsx`):

```tsx
<PageContainer width="reading">…</PageContainer>
```

- `width="wide"` caps at `--page-width-wide` (80rem) — dashboards, directories, and feeds (Marketplace, Activity, Workspaces, Connections). The default for top-level pages.
- `width="reading"` caps at `--page-width-reading` (56rem) — true forms and prose (Marketplace Sources). Not for directories or feeds — 896px reads as "broken" next to wide siblings on a large monitor (DOR-1082).
- `width="full"` fills the pane with the shared gutters (Team, Tasks).

Both cap tokens live in `index.css` next to the `--msg-*` family — widening a whole class of pages is a one-line token edit. The component owns the page scroller by default (pass `scroll={false}` when an inner list scrolls instead), and bakes in `w-full` so a flex parent can never shrink-wrap it. Never hand-roll `mx-auto max-w-*` page wrappers. Chat and room surfaces don't use it — their width system is the `--msg-*` token family (`--msg-content-max-width` caps message text).

## FilterBar Styling

The `FilterBar` compound component (`shared/ui/filter-bar/`) uses the standard design tokens. Its sub-components follow these styling conventions:

| Sub-component       | Key styles                                                      |
| ------------------- | --------------------------------------------------------------- |
| Root container      | `flex flex-wrap items-center gap-2 px-4 py-3`                   |
| Search input        | Standard `text-sm` input with debounced URL sync                |
| Primary pills       | Enum options as inline segmented buttons                        |
| Active filter chips | Removable badges with `X` icon, semantic color via `colors` map |
| Sort selector       | Dropdown with field + direction toggle                          |
| Result count        | `text-xs text-muted-foreground` inline summary                  |

Enum filters support per-option color classes via the schema's `colors` record (e.g., `{ active: 'text-emerald-400', stale: 'text-muted-foreground' }`). These are Tailwind classes, not raw colors — they participate in dark mode automatically.

See `contributing/design-system.md` for the full FilterBar component specification.

## Anti-Patterns

```tsx
// ❌ NEVER use arbitrary values when semantic tokens exist
<div className="bg-[#ffffff] text-[#000000]">
  // Bypasses theme, breaks dark mode
</div>

// ✅ Use semantic tokens
<div className="bg-background text-foreground">
  // Theme-aware, automatic dark mode
</div>
```

```tsx
// ❌ NEVER use inline styles for themeable properties
<div style={{ backgroundColor: '#ffffff', color: '#000000' }}>
  // Bypasses dark mode, not responsive
</div>

// ✅ Use Tailwind classes
<div className="bg-background text-foreground">
  // Theme-aware, can use responsive variants
</div>
```

```tsx
// ❌ Don't use string concatenation for conditional classes
<button className={`px-4 py-2 ${isActive ? 'bg-primary' : 'bg-muted'}`}>
  // Doesn't handle class conflicts, hard to read
</button>

// ✅ Use cn() utility
<button className={cn('px-4 py-2', isActive ? 'bg-primary' : 'bg-muted')}>
  // Handles conflicts, more readable
</button>
```

```tsx
// ❌ Don't forget dark mode variants for custom colors
<div className="bg-gray-100">
  // Looks wrong in dark mode
</div>

// ✅ Add dark: variants or use tokens
<div className="bg-gray-100 dark:bg-gray-900">
  // Works in both modes
</div>
// OR better:
<div className="bg-muted">
  // Token handles both modes automatically
</div>
```

```tsx
// ❌ Don't use pure black/white
<div className="bg-white text-black dark:bg-black dark:text-white">
  // Harsh: pure white glares, pure black is too stark
</div>

// ✅ Use the off-white and near-black neutrals from tokens
<div className="bg-background text-foreground">
  // Rich neutrals: hsl(0 0% 98%) in light, hsl(0 0% 4%) in dark
</div>
```

```tsx
// ❌ Don't hardcode border radius when design system defines it
<div className="rounded-[16px]">
  // Not maintainable, inconsistent
</div>

// ✅ Use semantic radius tokens
<div className="rounded-xl">
  // Uses --radius-lg (16px) from theme
</div>
```

Primitives are **owned, not vendored**. Portable controls belong in `packages/ui`;
remaining application controls belong in `layers/shared/ui/`. Extend the owning
implementation with a `cva` variant, keeping `className` for one-off overrides.
The client Button file is a re-export, so add its variants in the package.

```tsx
// ✅ Add a variant to the primitive itself
// File: packages/ui/src/button.tsx
const buttonVariants = cva('...', {
  variants: {
    variant: {
      default: 'bg-dui-primary text-dui-primary-foreground hover:bg-dui-primary/90',
      // New look? Add a variant here, not a new component.
      brand: 'bg-dui-brand text-dui-brand-foreground hover:bg-dui-brand/90',
    },
  },
});

// ✅ One-off override? Use the className prop callers already have.
<Button className="w-full" />;

// ❌ Don't fork a wrapper component around the primitive
import { Button as BaseButton } from './button';

export function Button(props) {
  return <BaseButton className="custom-override" {...props} />;
  // A second `Button` nobody remembers to keep in sync with the first
}
```

## Design System Quick Reference

The design system's key numbers:

| Element                | Specification                                           |
| ---------------------- | ------------------------------------------------------- |
| **Fonts**              | System UI stack (user-configurable via Settings)        |
| **Colors**             | HSL tokens via `:root`/`.dark` — never pure black/white |
| **Base radius**        | 8px (`--radius: 0.5rem`)                                |
| **Button height**      | 36px default (`--size-btn-md: 2.25rem`)                 |
| **Card padding**       | 24px (`p-6`)                                            |
| **Animation duration** | 100-300ms (fast to slower)                              |
| **Shadow hierarchy**   | soft → elevated → floating → modal                      |
| **Container widths**   | narrow (42rem), default (56rem), wide (72rem)           |

### Principles

The design principles live in one place: [design-system.md](design-system.md) → Design Philosophy and Anti-Patterns (honesty of materials, no fake depth, calm over stimulation, readability over decoration). This guide covers how to style, not what to design; where the two disagree, the design system wins.

## Adding a New Theme Token

A status/severity color (success, warning, error, info, pending) almost certainly already
exists — use the `status-*` tokens (`bg-status-warning-bg`, `text-status-warning-fg`,
`text-status-warning-dot` for icons, and their `success`/`error`/`info`/`pending` siblings) rather
than adding a new one. A bare `bg-warning`/`text-warning`-shaped class is never valid here — it
silently compiles to nothing, because Tailwind drops an unrecognized utility rather than erroring
(DOR-2444) — so always reach for the `status-` prefixed name. `apps/client/src/__tests__/status-color-classes.test.ts`
guards against that class shape reappearing.

The steps below are for a genuinely new, non-status token (a one-off brand accent, say):

1. **Add to `@theme inline`** in `apps/client/src/index.css`:

   ```css
   @theme inline {
     --color-highlight: hsl(var(--highlight));
     --color-highlight-foreground: hsl(var(--highlight-foreground));
   }
   ```

2. **Define HSL values** in `:root` and `.dark`:

   ```css
   :root {
     --highlight: 38 92% 50%; /* amber-500 equivalent */
     --highlight-foreground: 0 0% 9%;
   }

   .dark {
     --highlight: 38 92% 60%; /* slightly lighter in dark mode */
     --highlight-foreground: 0 0% 9%;
   }
   ```

3. **Use in components**:

   ```tsx
   <div className="bg-highlight text-highlight-foreground">Highlighted</div>
   ```

4. **Verify**: Check both light and dark modes in browser, and confirm text contrast clears
   4.5:1 on every surface it's painted on — see `apps/client/src/__tests__/status-warning-contrast.test.ts`
   for the pattern.

## Troubleshooting

### "Styles not applying in production"

**Cause**: Tailwind v4 scans source files via `@import 'tailwindcss'` — it automatically includes all files reachable from `index.css`. Classes are missing when they come from files outside that scan (e.g., third-party packages).

**Fix**: Add an explicit `@source` directive for any npm package that injects Tailwind classes at runtime:

```css
/* apps/client/src/index.css */
@source '../node_modules/streamdown/dist/*.js';
```

This is already present for `streamdown`. Add additional entries if you integrate another library that generates Tailwind class names dynamically.

### "Dark mode not working"

**Cause**: The theme store has not been initialized, or another style overrides the root scheme.

**Fix**: `layers/shared/model/use-theme.ts` initializes the singleton store and subscribes its resolved theme to the root classes. Verify with browser devtools that `<html class="dark">` toggles correctly.

No `suppressHydrationWarning` needed — this is a Vite SPA, not Next.js.

### "cn() not combining classes correctly"

**Cause**: Class conflicts not resolved (e.g., `p-4` and `p-6` both present).
**Fix**: Ensure `cn()` uses `clsx` + `tailwind-merge`:

```typescript
// src/layers/shared/lib/utils.ts
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs)); // twMerge handles conflicts
}
```

### "Custom utility classes not found"

**Cause**: Defined as a v3-style `@layer utilities` class, which Tailwind v4 treats as plain CSS, so variants such as `hover:` or `dark:` do not apply to it.
**Fix**: Define it with the `@utility` at-rule in index.css, as every existing custom utility does:

```css
/* apps/client/src/index.css */
@utility shadow-soft {
  box-shadow: var(--elevation-soft);
}
```

### "Token colors look wrong in dark mode"

**Cause**: Forgot to override the HSL variable in `.dark`.
**Fix**: Every token needs both `:root` and `.dark` definitions:

```css
:root {
  --custom: 200 50% 40%; /* Light mode */
}

.dark {
  --custom: 200 50% 60%; /* Dark mode — lighter */
}

@theme inline {
  --color-custom: hsl(var(--custom));
}
```

### "Shadcn component styling conflicts with custom classes"

**Cause**: CSS specificity — component styles override `className` prop.
**Fix**: Use `!important` sparingly, or modify component variant:

```tsx
// Option 1: Force override (use sparingly)
<Button className="!bg-accent !text-white">Custom</Button>;

// Option 2: Create wrapper with default variant
export function AccentButton(props) {
  return <Button variant="ghost" className="bg-accent text-white" {...props} />;
}
```

### "Responsive classes not working"

**Cause**: Using max-width breakpoints instead of min-width (Tailwind is mobile-first).
**Fix**: Apply base styles first, then override with breakpoints:

```tsx
// ❌ WRONG (desktop-first)
<div className="grid-cols-3 md:grid-cols-1">

// ✅ CORRECT (mobile-first)
<div className="grid-cols-1 md:grid-cols-3">
  {/* 1 column on mobile, 3 on tablet+ */}
</div>
```

## References

- **[contributing/design-system.md](./design-system.md)** - The design system: the source of truth for every design rule
- **[contributing/animations.md](./animations.md)** - Motion library patterns and spring physics
- **[apps/client/src/index.css](../apps/client/src/index.css)** - Live theme token definitions
- **[Tailwind CSS v4 Docs](https://tailwindcss.com/docs)** - Official Tailwind CSS documentation
- **[Shadcn UI](https://ui.shadcn.com)** - Component documentation and examples
- **[apps/client/src/layers/shared/model/](../apps/client/src/layers/shared/model/)** - useTheme hook for dark mode toggling
