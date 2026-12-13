// Single-key shortcuts (dashboard design §9.12) never fire while the person types: in a field,
// a combobox, an option list (a picker's listbox) or anything editable.

export const isTyping = (el: Element | null): boolean =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el.matches("input, textarea, select, [role='combobox'], [role='listbox'], [role='listbox'] *"));

/**
 * Open layers that own the keyboard (restyle design §10.1): menus, popovers, modal dialogs and
 * sheets. Single-key shortcuts never fire inside them. The non-modal thread sheet is not one.
 */
export const LAYERS =
  "[role=menu], [role=alertdialog], [data-radix-popper-content-wrapper], [role=dialog]:not([data-thread-pane]), [data-thread-pane][data-modal]";

/** The tablet's non-modal thread sheet (portaled out of <main>, still part of the screen). */
export const NON_MODAL_PANE = "[role=dialog][data-thread-pane]:not([data-modal])";
