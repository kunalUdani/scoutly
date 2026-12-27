// Links saved before accounts existed looked like /#/search/… and now live under /app.
if (location.hash.startsWith("#/")) location.replace(`/app${location.hash}`);
