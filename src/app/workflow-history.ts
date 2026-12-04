export type History<T> = {
  past: T[];
  current: T;
  future: T[];
  group: string | null;
};

export type HistoryAction<T> =
  | { type: "edit"; update: (current: T) => T; group?: string; record?: (before: T, after: T) => boolean }
  | { type: "transient"; update: (current: T) => T }
  | { type: "finish" | "undo" | "redo" };

const limit = 100;

export function workflowHistory<T>(state: History<T>, action: HistoryAction<T>): History<T> {
  switch (action.type) {
    case "transient":
      return { ...state, current: action.update(state.current) };
    case "finish":
      return state.group === null ? state : { ...state, group: null };
    case "edit": {
      const current = action.update(state.current);
      if (current === state.current) return state;
      if (action.record && !action.record(state.current, current)) return { ...state, current };
      const group = action.group ?? null;
      const past = group !== null && group === state.group
        ? state.past
        : [...state.past.slice(1 - limit), state.current];
      return { past, current, future: [], group };
    }
    case "undo": {
      if (!state.past.length) return state;
      const current = state.past[state.past.length - 1];
      return { past: state.past.slice(0, -1), current, future: [state.current, ...state.future], group: null };
    }
    case "redo": {
      if (!state.future.length) return state;
      return { past: [...state.past, state.current], current: state.future[0], future: state.future.slice(1), group: null };
    }
  }
}
