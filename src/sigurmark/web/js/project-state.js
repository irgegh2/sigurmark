class ProjectState {
  constructor() {
    this.images = [];
    this.currentImageIndex = -1;
    this.currentVideoMeta = null;
    this.classes = [
      { id: 'cls_person_clean', name: 'Человек без оружия', color: '#3b82f6' },
      { id: 'cls_threat_gun', name: 'Человек с оружием', color: '#ef4444' },
      { id: 'cls_weapon_rifle', name: 'Автомат', color: '#f59e0b' },
      { id: 'cls_weapon_pistol', name: 'Пистолет', color: '#f59e0b' },
      { id: 'cls_weapon_shotgun', name: 'Дробовик', color: '#f59e0b' },
      { id: 'cls_weapon_knife', name: 'Холодное оружие', color: '#f59e0b' }
    ];
    this.activeClassId = this.classes[0].id;
  }

  replaceFrames(frames) {
    this.images = frames.map(f => ({
      id: f.id,
      name: f.name,
      url: f.url,
      source_kind: f.source_kind,
      missing_media: f.missing_media || false,
      frame_idx: f.frame_idx,
      timecode: f.timecode,
      sequence_idx: f.sequence_idx,
      width: f.width,
      height: f.height,
      shapes: f.shapes || [],
      threat_status: f.threat_status || 'clear',
      summary: f.summary || '',
      user_notes: f.user_notes || ''
    }));
  }

  snapshot() {
    return {
      classes: this.classes,
      activeClassId: this.activeClassId,
      activeFrameId: this.images[this.currentImageIndex]?.id || null,
      images: this.images.map(({ url, missing_media, ...frame }) => frame)
    };
  }
}

export { ProjectState };
