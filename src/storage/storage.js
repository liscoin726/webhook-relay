const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

class FileStorage extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      directory: config.directory || './webhooks',
      maxFiles: config.maxFiles || 10000,
      maxAge: config.maxAge || 86400000,
      compression: config.compression || false,
      ...config
    };

    this._ensureDirectory();
    this.fileCount = 0;
    this._updateFileCount();
  }

  _ensureDirectory() {
    if (!fs.existsSync(this.config.directory)) {
      fs.mkdirSync(this.config.directory, { recursive: true });
    }
  }

  _updateFileCount() {
    try {
      const files = fs.readdirSync(this.config.directory);
      this.fileCount = files.length;
    } catch (error) {
      this.fileCount = 0;
    }
  }

  async save(id, data) {
    if (this.fileCount >= this.config.maxFiles) {
      await this.cleanup();
    }

    const filePath = this._getFilePath(id);
    const content = JSON.stringify({
      id,
      data,
      timestamp: Date.now()
    });

    return new Promise((resolve, reject) => {
      fs.writeFile(filePath, content, 'utf8', (error) => {
        if (error) {
          this.emit('error', error);
          reject(error);
        } else {
          this.fileCount++;
          this.emit('saved', { id, path: filePath });
          resolve(filePath);
        }
      });
    });
  }

  async load(id) {
    const filePath = this._getFilePath(id);

    return new Promise((resolve, reject) => {
      fs.readFile(filePath, 'utf8', (error, content) => {
        if (error) {
          if (error.code === 'ENOENT') {
            resolve(null);
          } else {
            reject(error);
          }
        } else {
          try {
            const parsed = JSON.parse(content);
            resolve(parsed);
          } catch (parseError) {
            reject(parseError);
          }
        }
      });
    });
  }

  async delete(id) {
    const filePath = this._getFilePath(id);

    return new Promise((resolve, reject) => {
      fs.unlink(filePath, (error) => {
        if (error && error.code !== 'ENOENT') {
          reject(error);
        } else {
          this.fileCount--;
          this.emit('deleted', { id });
          resolve();
        }
      });
    });
  }

  async list(options = {}) {
    const { limit = 100, offset = 0, sort = 'desc' } = options;

    return new Promise((resolve, reject) => {
      fs.readdir(this.config.directory, (error, files) => {
        if (error) {
          reject(error);
          return;
        }

        const items = files
          .filter(f => f.endsWith('.json'))
          .map(f => {
            const filePath = path.join(this.config.directory, f);
            const stats = fs.statSync(filePath);
            return {
              id: f.replace('.json', ''),
              path: filePath,
              size: stats.size,
              created: stats.birthtime,
              modified: stats.mtime
            };
          });

        items.sort((a, b) => {
          const diff = b.modified - a.modified;
          return sort === 'desc' ? diff : -diff;
        });

        const paginated = items.slice(offset, offset + limit);
        resolve({
          items: paginated,
          total: items.length,
          limit,
          offset
        });
      });
    });
  }

  async cleanup(maxAge = this.config.maxAge) {
    const now = Date.now();
    const cutoff = now - maxAge;

    return new Promise((resolve, reject) => {
      fs.readdir(this.config.directory, (error, files) => {
        if (error) {
          reject(error);
          return;
        }

        let deleted = 0;
        const promises = [];

        for (const file of files) {
          const filePath = path.join(this.config.directory, file);
          const stats = fs.statSync(filePath);

          if (stats.mtime.getTime() < cutoff) {
            promises.push(
              new Promise((res) => {
                fs.unlink(filePath, (err) => {
                  if (!err) {
                    deleted++;
                    this.fileCount--;
                  }
                  res();
                });
              })
            );
          }
        }

        Promise.all(promises).then(() => {
          this.emit('cleanup', { deleted });
          resolve(deleted);
        });
      });
    });
  }

  _getFilePath(id) {
    return path.join(this.config.directory, `${id}.json`);
  }

  getStats() {
    return {
      directory: this.config.directory,
      fileCount: this.fileCount,
      maxFiles: this.config.maxFiles
    };
  }
}

class MemoryStorage extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      maxItems: config.maxItems || 10000,
      maxAge: config.maxAge || 86400000,
      ...config
    };

    this.store = new Map();
  }

  async save(id, data) {
    if (this.store.size >= this.config.maxItems) {
      await this.cleanup();
    }

    const item = {
      id,
      data,
      timestamp: Date.now()
    };

    this.store.set(id, item);
    this.emit('saved', { id });
    return id;
  }

  async load(id) {
    const item = this.store.get(id);
    return item || null;
  }

  async delete(id) {
    const deleted = this.store.delete(id);
    if (deleted) {
      this.emit('deleted', { id });
    }
    return deleted;
  }

  async list(options = {}) {
    const { limit = 100, offset = 0, sort = 'desc' } = options;

    const items = Array.from(this.store.values());

    items.sort((a, b) => {
      const diff = b.timestamp - a.timestamp;
      return sort === 'desc' ? diff : -diff;
    });

    const paginated = items.slice(offset, offset + limit);

    return {
      items: paginated,
      total: items.length,
      limit,
      offset
    };
  }

  async cleanup(maxAge = this.config.maxAge) {
    const now = Date.now();
    const cutoff = now - maxAge;
    let deleted = 0;

    for (const [id, item] of this.store.entries()) {
      if (item.timestamp < cutoff) {
        this.store.delete(id);
        deleted++;
      }
    }

    this.emit('cleanup', { deleted });
    return deleted;
  }

  clear() {
    const count = this.store.size;
    this.store.clear();
    this.emit('cleared', { count });
    return count;
  }

  getStats() {
    return {
      itemCount: this.store.size,
      maxItems: this.config.maxItems
    };
  }
}

module.exports = { FileStorage, MemoryStorage };
