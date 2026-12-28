import RAPIER from '@dimforge/rapier3d-compat';
import { Game } from './game/Game';
import { loadAssets } from './game/gfx/assets';
import './style.css';

async function bootstrap(): Promise<void> {
  const loading = document.getElementById('loading')!;
  try {
    const [assets] = await Promise.all([
      loadAssets((f) => (loading.textContent = `Loading… ${Math.round(f * 100)}%`)),
      RAPIER.init(),
    ]);
    const game = new Game(document.getElementById('app')!, assets);
    game.start();
    loading.classList.add('hidden');
    if (import.meta.env.DEV) {
      (window as unknown as { game: Game }).game = game;
    }
  } catch (err) {
    loading.textContent = 'Failed to start. Check the console for details.';
    throw err;
  }
}

void bootstrap();
