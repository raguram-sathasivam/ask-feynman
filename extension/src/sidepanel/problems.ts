// Titles and recovery steps for every failure the panel can show. The
// message itself comes from the backend, launcher or service worker; these
// add what to do next. Steps never include secrets or raw upstream text.

export interface Guidance {
  title: string;
  steps: string[];
  retry: boolean; // whether "Try again" makes sense (it is always an explicit click)
}

const STATUS = 'Run ./scripts/status.sh in the ask-feynman folder to check every part.';

export const GUIDANCE: Record<string, Guidance> = {
  docker_not_running: { title: 'Docker is not running', steps: ['Start OrbStack or Docker Desktop and wait until it is ready.', 'Click Try again.'], retry: true },
  docker_cli_missing: { title: 'Docker was not found', steps: ['Install or start OrbStack or Docker Desktop.', 'Run ./scripts/install.sh again.'], retry: true },
  container_missing: { title: 'The backend container does not exist', steps: ['In the ask-feynman folder run: docker compose up -d', 'Click Try again.'], retry: true },
  container_stopped: { title: 'The backend container is stopped', steps: ['In the ask-feynman folder run: docker compose up -d', 'Click Try again.'], retry: true },
  launcher_config_missing: { title: 'The launcher is not set up', steps: ['Run ./scripts/install.sh.'], retry: true },
  native_host_missing: { title: 'The native host is not registered', steps: ['Run ./scripts/install.sh.', 'Reload Ask Feynman in chrome://extensions.'], retry: true },
  native_host_forbidden: { title: 'Extension ID does not match the native host', steps: ['Load the extension from extension/dist (its ID must match extension/extension-id.txt).', 'Run ./scripts/install.sh.'], retry: true },
  host_exited: { title: 'The backend connection closed', steps: [STATUS], retry: true },
  connection_lost: { title: 'The answer did not arrive', steps: ['Click Try again to send it once more.'], retry: true },
  missing_credentials: {
    title: 'No OpenRouter key is set',
    steps: ['Put OPENROUTER_API_KEY=… in the .env file in the ask-feynman folder.', 'Run: docker compose up -d --force-recreate', 'Click Try again.'],
    retry: true,
  },
  invalid_credentials: {
    title: 'OpenRouter rejected the key',
    steps: ['Replace OPENROUTER_API_KEY in .env with a valid key from openrouter.ai/keys.', 'Run: docker compose up -d --force-recreate'],
    retry: true,
  },
  insufficient_credits: { title: 'Not enough OpenRouter credits', steps: ['Add credits at openrouter.ai/credits, then click Try again.'], retry: true },
  rate_limited: { title: 'Rate limited', steps: ['Wait a minute, then click Try again.'], retry: true },
  model_unavailable: {
    title: 'The model is unavailable',
    steps: ['Your selection is kept; try again later.', 'If the model was retired or mistyped, change OPENROUTER_MODEL in compose.yaml, then run: docker compose up -d'],
    retry: true,
  },
  image_unsupported: { title: 'The image could not be processed', steps: ['Your selection is kept. Try again later, or select a smaller region.'], retry: true },
  content_rejected: { title: 'The request was declined', steps: ['The provider declined this content.'], retry: false },
  upstream_timeout: { title: 'OpenRouter took too long', steps: ['Click Try again.'], retry: true },
  upstream_error: { title: 'OpenRouter had a problem', steps: ['Click Try again in a moment.'], retry: true },
  connection_failed: { title: 'Could not reach OpenRouter', steps: ['Check your internet connection, then click Try again.'], retry: true },
  bad_upstream_response: { title: 'Unexpected response from OpenRouter', steps: ['Click Try again.'], retry: true },
  empty_answer: { title: 'The model returned no answer', steps: ['Click Try again, or select a shorter passage.'], retry: true },
  invalid_reply: {
    title: 'The answer did not follow the format',
    steps: ['The model sent a reply that failed the answer check twice, so nothing is shown.', 'Click Try again, or select a shorter passage.'],
    retry: true,
  },
  message_too_large: { title: 'The selection is too large', steps: ['Select a smaller passage or region.'], retry: false },
  invalid_request: { title: 'The request was rejected', steps: ['Reload the extension and run ./scripts/install.sh so both sides match.'], retry: false },
  busy: { title: 'Too many explanations at once', steps: ['Wait for the others to finish, then click Try again.'], retry: true },
  not_an_article: {
    title: 'Off for this page',
    steps: ['Ask Feynman runs on articles. If this page is one, explain it anyway or always allow the site. Site lists edits both lists.'],
    retry: false,
  },
  no_selection: { title: 'No selection found', steps: ['Select text on the page first, or paste it below.'], retry: false },
  capture_blocked: { title: 'This page cannot be captured', steps: ['Paste the text into the box below instead.'], retry: false },
  crop_failed: { title: 'The region could not be prepared', steps: ['Start region selection again and drag a smaller area.'], retry: false },
  invalid_crop: { title: 'The region could not be used', steps: ['Start region selection again.'], retry: false },
};

export function guidanceFor(code: string): Guidance {
  return GUIDANCE[code] ?? { title: 'Something went wrong', steps: [STATUS], retry: true };
}
