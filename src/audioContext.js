/* The one audio context behind the app's click and success sounds. */
let context = null;

export const getAudioCtx = () => {
  if (!context || context.state === 'closed') {
    context = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (context.state === 'suspended') context.resume();
  return context;
};

// Hand the phone's audio over to its own voice or to the microphone.
export const releaseSoundEffects = async () => {
  if (context?.state === 'running') await context.suspend().catch(() => {});
};
