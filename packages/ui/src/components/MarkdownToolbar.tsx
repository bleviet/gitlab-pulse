import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  Bold,
  Code,
  Heading,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Plus,
  Quote,
  Slash,
  Strikethrough,
  Table,
  type LucideIcon,
} from "lucide-react";
import { applyFormat } from "../lib/applyEdit";
import type { FormatAction } from "../lib/markdownEdit";

const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform) ? "Cmd" : "Ctrl";

interface ButtonSpec {
  action: FormatAction;
  label: string;
  shortcut?: string;
  icon: LucideIcon;
}

interface MenuItemSpec {
  action: FormatAction;
  label: string;
}

const BEFORE_MENU: readonly ButtonSpec[] = [
  { action: "bold", label: "Bold", shortcut: `${MOD}+B`, icon: Bold },
  { action: "italic", label: "Italic", shortcut: `${MOD}+I`, icon: Italic },
  { action: "strike", label: "Strikethrough", shortcut: `${MOD}+Shift+X`, icon: Strikethrough },
  { action: "quote", label: "Quote", icon: Quote },
  { action: "code", label: "Code", icon: Code },
  { action: "link", label: "Link", shortcut: `${MOD}+K`, icon: Link },
  { action: "bullet", label: "Bulleted list", shortcut: `${MOD}+Shift+8`, icon: List },
  { action: "numbered", label: "Numbered list", shortcut: `${MOD}+Shift+7`, icon: ListOrdered },
  { action: "task", label: "Task list", shortcut: `${MOD}+Shift+9`, icon: ListChecks },
  { action: "table", label: "Table", icon: Table },
  { action: "slash", label: "Quick action", icon: Slash },
];

const TEXT_STYLES: readonly MenuItemSpec[] = [
  { action: "normal", label: "Normal text" },
  { action: "heading1", label: "Heading 1" },
  { action: "heading2", label: "Heading 2" },
  { action: "heading3", label: "Heading 3" },
  { action: "heading4", label: "Heading 4" },
];

const MORE_BLOCKS: readonly MenuItemSpec[] = [
  { action: "rule", label: "Horizontal rule" },
  { action: "details", label: "Collapsible section" },
  { action: "mermaid", label: "Mermaid diagram" },
];

interface ItemProps {
  tabIndex: number;
  "data-toolbar-item": "";
  onFocus: () => void;
}

interface ToolbarMenuProps {
  label: string;
  icon: LucideIcon;
  items: readonly MenuItemSpec[];
  disabled: boolean;
  itemProps: ItemProps;
  onSelect: (action: FormatAction) => void;
}

/** A toolbar button that opens a short menu. Arrow keys move in it, Escape closes it. */
function ToolbarMenu({ label, icon: Icon, items, disabled, itemProps, onSelect }: ToolbarMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    rootRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onPointerDown = (e: MouseEvent) => {
      if (e.target instanceof Node && !rootRef.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleMenuKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const entries = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const at = entries.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : entries.length - 1;
      entries[(at + step) % entries.length]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div className="markdown-toolbar-menu" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="markdown-toolbar-btn"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        {...itemProps}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Icon size={15} aria-hidden="true" />
      </button>
      {open && (
        <ul className="markdown-toolbar-popover" role="menu" aria-label={label} onKeyDown={handleMenuKey}>
          {items.map((item) => (
            <li key={item.action} role="none">
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="markdown-toolbar-option"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setOpen(false);
                  onSelect(item.action);
                }}
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface MarkdownToolbarProps {
  /** The textarea the buttons edit; read when a button is pressed, so typing never re-renders the toolbar. */
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** True while the field shows the preview. */
  disabled: boolean;
  /** Names the toolbar for assistive technology: "Comment" gives "Comment formatting". */
  label: string;
}

/**
 * Formatting buttons for a Markdown textarea. One tab stop with Left/Right/Home/End between the buttons
 * (roving tabindex). Memoized; its props only change when the field switches between Edit and Preview.
 */
export const MarkdownToolbar = memo(function MarkdownToolbar({ textareaRef, disabled, label }: MarkdownToolbarProps) {
  const [active, setActive] = useState(0);
  const toolbarRef = useRef<HTMLDivElement>(null);

  const run = useCallback(
    (action: FormatAction) => {
      if (textareaRef.current) applyFormat(textareaRef.current, action);
    },
    [textareaRef],
  );

  const itemProps = (index: number): ItemProps => ({
    tabIndex: index === active ? 0 : -1,
    "data-toolbar-item": "",
    onFocus: () => setActive(index),
  });

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!(e.target instanceof HTMLElement) || !e.target.hasAttribute("data-toolbar-item")) return;
    const items = Array.from(toolbarRef.current?.querySelectorAll<HTMLElement>("[data-toolbar-item]") ?? []);
    const at = items.indexOf(e.target);
    let next: number;
    if (e.key === "ArrowRight") next = (at + 1) % items.length;
    else if (e.key === "ArrowLeft") next = (at + items.length - 1) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else return;
    e.preventDefault();
    items[next]?.focus();
  };

  return (
    <div
      ref={toolbarRef}
      className="markdown-toolbar"
      role="toolbar"
      aria-label={`${label} formatting`}
      onKeyDown={handleKeyDown}
    >
      <ToolbarMenu
        label="Text style"
        icon={Heading}
        items={TEXT_STYLES}
        disabled={disabled}
        itemProps={itemProps(0)}
        onSelect={run}
      />
      {BEFORE_MENU.map(({ action, label: name, shortcut, icon: Icon }, i) => (
        <button
          key={action}
          type="button"
          className="markdown-toolbar-btn"
          aria-label={name}
          title={shortcut ? `${name} (${shortcut})` : name}
          disabled={disabled}
          {...itemProps(i + 1)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => run(action)}
        >
          <Icon size={15} aria-hidden="true" />
        </button>
      ))}
      <ToolbarMenu
        label="More formatting"
        icon={Plus}
        items={MORE_BLOCKS}
        disabled={disabled}
        itemProps={itemProps(BEFORE_MENU.length + 1)}
        onSelect={run}
      />
    </div>
  );
});
