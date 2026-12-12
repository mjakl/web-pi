import { configUseCases } from "./config.ts";
import { createShared, type WorkspaceDeps } from "./deps.ts";
import { dictationUseCases } from "./dictation.ts";
import { fileUseCases } from "./files.ts";
import { liveUseCases } from "./live.ts";
import { sessionUseCases } from "./sessions.ts";
import { voiceUseCases } from "./voice.ts";

// The application service. Inbound port for every page and partial: the web
// layer renders what this returns and never touches Pi or the file system.
// One flat object, composed from use-case families over one set of
// shared internals (deps.ts); the families never import each other.

export type {
  FileScope,
  FileView,
  NewSessionView,
  SavedObservation,
  SavedObservationOptions,
  SavedSessionUpdate,
  SessionView,
  SidebarView,
  ViewOptions,
} from "./views.ts";
export { InspectionOnlySession } from "./views.ts";

export type Workspace = ReturnType<typeof createWorkspace>;

export function createWorkspace(deps: WorkspaceDeps) {
  const shared = createShared(deps);
  return {
    requireWritableSession: shared.requireWritableSession,
    ...sessionUseCases(shared),
    ...liveUseCases(shared),
    ...voiceUseCases(shared),
    ...fileUseCases(shared),
    ...configUseCases(shared),
    ...dictationUseCases(deps),
  };
}
