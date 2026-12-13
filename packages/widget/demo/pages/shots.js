// The /shots fixture's canvas (a known orange) and its nested scroller scrolled to the middle.
const c = document.getElementById("paint");
const g = c.getContext("2d");
g.fillStyle = "#f59e0b";
g.fillRect(0, 0, c.width, c.height);
document.getElementById("scroller").scrollTop = 120;
