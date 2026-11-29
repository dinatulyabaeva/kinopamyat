export const typeFor=name=>({
 'html':'text/html; charset=utf-8','js':'text/javascript; charset=utf-8','mjs':'text/javascript; charset=utf-8','css':'text/css; charset=utf-8','md':'text/plain; charset=utf-8','svg':'image/svg+xml','webp':'image/webp','json':'application/json; charset=utf-8','zip':'application/zip','pdf':'application/pdf','png':'image/png','py':'text/plain; charset=utf-8','txt':'text/plain; charset=utf-8','idx':'application/octet-stream','pack':'application/octet-stream'
})[name.split('.').pop()]||'text/plain; charset=utf-8';
