'use client';

import { useEffect } from 'react';
import { trackViewContent } from './Analytics';

/** Fires ViewContent (Pixel + CAPI, same event_id) once when the villa page opens. */
export default function MetaViewContent() {
  useEffect(() => trackViewContent(), []);
  return null;
}
