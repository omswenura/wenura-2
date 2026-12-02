if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).catch(error => {
      console.error('Could not prepare the offline app shell.', error);
    });
  });
}
