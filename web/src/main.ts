import '@unwreck/core/reset';
import '@unwreck/core/fonts.css';
import '@unwreck/core/css';
import '@unwreck/core/palettes/unburnt';
import '@unwreck/core/palettes/unlit';
import '@fontsource-variable/ibm-plex-sans/wght.css';
import '@fontsource/ubuntu-mono/latin-400.css';
import '@fontsource/ubuntu-mono/latin-700.css';
import './styles/base.css';

import { mount } from 'svelte';
import App from './App.svelte';

const target = document.getElementById('app');
if (!target) {
  throw new Error('Missing #app mount node');
}

mount(App, { target });
