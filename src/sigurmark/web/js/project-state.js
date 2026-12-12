class ProjectState {
  constructor() {
    this.images = [];
    this.framesById = new Map();
    this.currentImageIndex = -1;
    this.selectedFrameId = null;
    this.currentVideoMeta = null;
    this.videos = [];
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
      display_path: f.display_path,
      source_id: f.source_id,
      media_batch: f.media_batch,
      image_suffix: f.image_suffix,
      url: f.url,
      source_kind: f.source_kind,
      missing_media: f.missing_media || false,
      excluded: f.excluded === true,
      automation: f.automation || null,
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
    this.framesById = new Map(this.images.map((frame, index) => [frame.id, { frame, index }]));
  }

  snapshot() {
    return {
      classes: this.classes,
      activeClassId: this.activeClassId,
      activeFrameId: this.selectedFrameId,
      images: this.images.map(({ url, missing_media, ...frame }) => frame)
    };
  }
}

export { ProjectState };
