import { runtimeApiUrl } from './runtime-api';

export const environment = {
  production: true,
  // API_URL at container start (see runtime-api.ts), else the pianoml.org API.
  api: runtimeApiUrl("https://api.pianoml.org"),
  // Send runtime errors to the backend (issue #409)
  errorReporting: true
};
