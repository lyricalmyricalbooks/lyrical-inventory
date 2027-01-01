// What the type checker can't work out for itself. For the checker only:
// nothing here reaches the app.

export {};

declare global {
  /** Written into the build by vite.config.js. */
  const __GIT_COMMIT_DATE__: string;
  const __AGENT_PRINT__: string;

  /** The screens' buttons call functions the features put on the window. */
  interface Window { [name: string]: any }

  /**
   * An element looked up by its id could be any kind: a field, a dialog, a
   * list. These are the parts of particular kinds the screens use; anything
   * else on an element is still checked, so a mistyped name is caught.
   */
  interface Element {
    value: any; checked: any; disabled: any; readOnly: any; required: any; placeholder: any;
    files: any; options: any; selectedOptions: any; selectedIndex: any; selected: any; indeterminate: any;
    type: any; name: any; min: any; max: any; step: any; multiple: any; form: any; elements: any;
    href: any; src: any; alt: any; download: any; htmlFor: any; label: any; open: any; content: any;
    width: any; height: any; naturalWidth: any; naturalHeight: any; complete: any; getContext: any; toDataURL: any; toBlob: any;
    select: any; reset: any; close: any; showModal: any; requestSubmit: any; setSelectionRange: any;
    selectionStart: any; selectionEnd: any; checkValidity: any; reportValidity: any; setCustomValidity: any;
    style: any; dataset: any; hidden: any; title: any; onclick: any; onchange: any; oninput: any; onkeydown: any;
    innerText: any; offsetWidth: any; offsetHeight: any; offsetParent: any; focus: any; blur: any; click: any; isContentEditable: any; inert: any; tabIndex: any;
    validity: any; defaultValue: any; contentWindow: any; srcObject: any; videoWidth: any; videoHeight: any; add: any; play: any;
    rel: any; integrity: any; crossOrigin: any; async: any; showPicker: any; hidePopover: any; showPopover: any;
  }

  /** What an event happened on: in a page, always an element. */
  interface EventTarget {
    closest: any; matches: any; value: any; checked: any; files: any; dataset: any; id: any; disabled: any;
    getAttribute: any; hasAttribute: any; classList: any; tagName: any; result: any; error: any; isContentEditable: any;
  }

  /** What the services and the carriers' answers add to an error. */
  interface Error {
    status?: any; code?: any; body?: any; retryAfter?: any; retryable?: any; details?: any; data?: any; __alreadyFriendly?: any;
    canadaPostCode?: any; additionalMessages?: any; outcomeUnknown?: any; alreadyBought?: any; purchaseFailed?: any; pending?: any;
  }

  /**
   * Amounts are stored as numbers or as text (see NumberLike), and both of
   * these read either one. Dates are checked with isNaN.
   */
  function parseFloat(value: string | number): number;
  function parseInt(value: string | number, radix?: number): number;
  function isNaN(value: number | Date): boolean;

  /** Vite's own additions. */
  interface ImportMeta { env: any }
}
