function getBounds(shape) {
  if (shape.type === 'bbox') {
    const xmin = Math.min(shape.x, shape.x + shape.width);
    const ymin = Math.min(shape.y, shape.y + shape.height);
    const width = Math.abs(shape.width);
    const height = Math.abs(shape.height);
    return {
      xmin: Math.round(xmin),
      ymin: Math.round(ymin),
      xmax: Math.round(xmin + width),
      ymax: Math.round(ymin + height),
      width: Math.round(width),
      height: Math.round(height)
    };
  } else if (shape.type === 'polygon' && shape.points && shape.points.length > 0) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    shape.points.forEach(p => {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    });
    return {
      xmin: Math.round(minX),
      ymin: Math.round(minY),
      xmax: Math.round(maxX),
      ymax: Math.round(maxY),
      width: Math.round(maxX - minX),
      height: Math.round(maxY - minY)
    };
  }
  return { xmin: 0, ymin: 0, xmax: 0, ymax: 0, width: 0, height: 0 };
}

function escapeXml(unsafe) {
  return unsafe.replace(/[<>&'"]/g, function (c) {
    switch (c) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case '\'': return '&apos;';
      case '"': return '&quot;';
    }
  });
}

export { getBounds, escapeXml };
