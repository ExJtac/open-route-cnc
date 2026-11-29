const assets = import.meta.glob('../node_modules/lucide-static/icons/{activity,arrow-down,arrow-down-to-line,arrow-left,arrow-right,arrow-up,axis-3d,box,check,chevron-down,chevron-right,circle,circle-help,copy,cpu,crosshair,cursor-arrow,drafting-compass,eye,file,folder-open,grid-2x2,hand,layers,lock-keyhole,maximize,minus,mouse-pointer-2,move,octagon-alert,pause,pencil,play,plus,redo-2,rotate-ccw,save,scan-line,settings-2,shapes,square,step-back,trash-2,triangle-alert,undo-2,upload,waypoints,x}.svg', { query: '?raw', import: 'default', eager: true });

export function icon(name) {
  const asset = assets[`../node_modules/lucide-static/icons/${name}.svg`];
  return asset ? asset.replace('<svg', '<svg aria-hidden="true" focusable="false"') : '';
}
