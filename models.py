"""Database models for weighbridge billing configuration."""

from flask_sqlalchemy import SQLAlchemy

db = SQLAlchemy()


class StandardCharge(db.Model):
    """Global standard weight/rate tiers.

    Maps a logged rate threshold to a corrected standard rate.
    e.g., If logged_rate <= 125, apply standard_rate = 100.
    """
    __tablename__ = 'standard_charges'

    id = db.Column(db.Integer, primary_key=True)
    max_logged_rate = db.Column(db.Float, nullable=False, unique=True)
    standard_rate = db.Column(db.Float, nullable=False)

    def to_dict(self):
        return {
            'id': self.id,
            'max_logged_rate': self.max_logged_rate,
            'standard_rate': self.standard_rate,
        }


class Company(db.Model):
    """A company (supplier) with specific concession rates."""
    __tablename__ = 'companies'

    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(200), nullable=False, unique=True)
    concessions = db.relationship(
        'Concession', backref='company', cascade='all, delete-orphan',
        lazy=True
    )

    def to_dict(self):
        return {
            'id': self.id,
            'name': self.name,
            'concessions': [c.to_dict() for c in self.concessions],
        }


class Concession(db.Model):
    """Maps a standard rate to a company-specific concession rate."""
    __tablename__ = 'concessions'

    id = db.Column(db.Integer, primary_key=True)
    company_id = db.Column(
        db.Integer, db.ForeignKey('companies.id'), nullable=False
    )
    standard_rate = db.Column(db.Float, nullable=False)
    concession_rate = db.Column(db.Float, nullable=False)

    def to_dict(self):
        return {
            'id': self.id,
            'standard_rate': self.standard_rate,
            'concession_rate': self.concession_rate,
        }
