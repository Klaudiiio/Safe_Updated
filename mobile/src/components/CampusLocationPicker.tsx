import { useState } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Check, ChevronDown, ChevronUp, MapPin } from 'lucide-react-native';
import {
  CAMPUS_BUILDINGS,
  FLOOR_NOT_SURE,
  OTHER_PLACE,
  type CampusLocation,
} from '../constants/campusBuildings';

interface CampusLocationPickerProps {
  value: CampusLocation;
  onChange: (value: CampusLocation) => void;
}

interface Option {
  key: string;
  label: string;
  hint?: string;
}

const BUILDING_OPTIONS: Option[] = [
  ...CAMPUS_BUILDINGS.map((building) => ({
    key: building.number,
    label: `Building ${building.number}`,
    hint: building.name,
  })),
  { key: OTHER_PLACE, label: 'Other building or place', hint: 'Not in this list: type it instead' },
];

/** Building and floor dropdowns. The lists open in place, so they work inside a popup form. */
export default function CampusLocationPicker({ value, onChange }: CampusLocationPickerProps) {
  const [open, setOpen] = useState<'building' | 'floor' | null>(null);
  const building = CAMPUS_BUILDINGS.find((item) => item.number === value.building);
  const isOther = value.building === OTHER_PLACE;

  const floorOptions: Option[] = building
    ? [
        ...building.floors.map((floor) => ({ key: floor.name, label: floor.name, hint: floor.offices })),
        { key: FLOOR_NOT_SURE, label: 'Not sure' },
      ]
    : [];

  const pickBuilding = (key: string) => {
    if (key !== value.building) onChange({ building: key, floor: '', detail: '' });
    // The floor is always asked next, so open its list right away.
    setOpen(key === OTHER_PLACE ? null : 'floor');
  };

  return (
    <View style={styles.group}>
      <Dropdown
        label="Building *"
        placeholder="Select a building"
        options={BUILDING_OPTIONS}
        selected={value.building}
        open={open === 'building'}
        onToggle={() => setOpen(open === 'building' ? null : 'building')}
        onSelect={pickBuilding}
      />

      {building && (
        <Dropdown
          label="Floor *"
          placeholder="Select a floor"
          options={floorOptions}
          selected={value.floor}
          open={open === 'floor'}
          onToggle={() => setOpen(open === 'floor' ? null : 'floor')}
          onSelect={(floor) => {
            onChange({ ...value, floor });
            setOpen(null);
          }}
        />
      )}

      {(building || isOther) && (
        <View>
          <FieldLabel text={isOther ? 'Building or place, and floor *' : 'Room or landmark (optional)'} />
          <TextInput
            style={styles.input}
            value={value.detail}
            onChangeText={(detail) => onChange({ ...value, detail })}
            onFocus={() => setOpen(null)}
            placeholder={isOther ? 'e.g. Building 8 2nd Floor' : 'e.g. Room 203, near the stairs'}
            placeholderTextColor="#94A3B8"
            accessibilityLabel={isOther ? 'Building or place, and floor' : 'Room or landmark, optional'}
            maxLength={100}
          />
        </View>
      )}
    </View>
  );
}

function FieldLabel({ text }: { text: string }) {
  return (
    <View style={styles.labelRow}>
      <MapPin size={14} color="#0284C7" />
      <Text style={styles.label}>{text}</Text>
    </View>
  );
}

function Dropdown({ label, placeholder, options, selected, open, onToggle, onSelect }: {
  label: string;
  placeholder: string;
  options: Option[];
  selected: string;
  open: boolean;
  onToggle: () => void;
  onSelect: (key: string) => void;
}) {
  const current = options.find((option) => option.key === selected);
  const Chevron = open ? ChevronUp : ChevronDown;

  return (
    <View>
      <FieldLabel text={label} />
      <TouchableOpacity
        style={[styles.input, styles.select, open && styles.selectOpen]}
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityLabel={`${label.replace(' *', '')}: ${current?.label ?? placeholder}`}
        accessibilityState={{ expanded: open }}
      >
        <View style={styles.optionCopy}>
          <Text style={current ? styles.selectText : styles.placeholder}>{current?.label ?? placeholder}</Text>
          {current?.hint ? <Text style={styles.hint}>{current.hint}</Text> : null}
        </View>
        <Chevron size={18} color="#0284C7" />
      </TouchableOpacity>
      {open && (
        <View style={styles.list}>
          {options.map((option, index) => {
            const isSelected = option.key === selected;
            return (
              <TouchableOpacity
                key={option.key}
                style={[styles.option, index > 0 && styles.optionBorder, isSelected && styles.optionSelected]}
                onPress={() => onSelect(option.key)}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
              >
                <View style={styles.optionCopy}>
                  <Text style={styles.optionText}>{option.label}</Text>
                  {option.hint ? <Text style={styles.hint}>{option.hint}</Text> : null}
                </View>
                {isSelected && <Check size={16} color="#0284C7" />}
              </TouchableOpacity>
            );
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 14, marginBottom: 16 },
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
  label: { fontSize: 12, fontWeight: '600', color: '#000000' },
  input: {
    borderWidth: 1, borderColor: '#BAE6FD', backgroundColor: '#F8FAFC', borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: '#000000',
  },
  select: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 },
  selectOpen: { borderColor: '#0284C7' },
  selectText: { fontSize: 14, fontWeight: '600', color: '#000000' },
  placeholder: { fontSize: 14, color: '#64748B' },
  hint: { fontSize: 12, color: '#475569', marginTop: 1 },
  list: { marginTop: 6, borderWidth: 1, borderColor: '#BAE6FD', borderRadius: 10, overflow: 'hidden', backgroundColor: '#FFFFFF' },
  option: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 9 },
  optionBorder: { borderTopWidth: 1, borderTopColor: '#F1F5F9' },
  optionSelected: { backgroundColor: '#E0F2FE' },
  optionCopy: { flex: 1 },
  optionText: { fontSize: 14, fontWeight: '600', color: '#000000' },
});
