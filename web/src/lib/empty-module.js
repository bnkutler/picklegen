// jsPDF imports html2canvas, dompurify and canvg for doc.html(), which this
// app never calls -- it lays every page out with the text API. Aliasing them
// here keeps ~250kB of unreachable code out of the download chunk.
export default {};
